import { Hono } from "hono";
import { z } from "zod";
import { hash_password } from "@xboard/wasm/worker";
import {
  emailAddress,
  id,
  resetPolicy,
  safeInt,
  subscriptionUrl,
  userFiltersInput,
} from "@xboard/contracts";
import { reservedAdministratorEmail } from "./bootstrap-admin";
import type { AppEnv } from "../env";
import { ApiError, audit, body, db, now, page, queryId } from "../lib";

// Use the same explicit projection for the list and detail: no authentication
// secrets, node credentials or internal provider payloads can leak through it.
const adminOnlineCount = `(SELECT COUNT(DISTINCT o.ip) FROM online_device o
   JOIN v2_server s ON s.id=o.node_id AND s.enabled=1 AND s.deleted_at IS NULL AND s.parent_id IS NULL
   JOIN server_group_members g ON g.server_id=s.id AND g.group_id=u.group_id
   WHERE o.user_id=u.id AND o.seen_at>unixepoch()-180 AND o.seen_at<=unixepoch() AND u.banned=0 AND u.plan_id IS NOT NULL
   AND (u.expired_at IS NULL OR u.expired_at>unixepoch()) AND u.u<u.transfer_enable-u.d)`;
export const adminUserFields = `u.id,u.email,u.remarks,u.plan_id,u.group_id,
 u.u,u.d,u.transfer_enable,u.expired_at,u.next_reset_at,u.reset_policy AS reset_traffic_method,
 u.reset_day,u.reset_month,u.speed_limit,u.device_limit,u.banned,u.is_admin,
 u.config_version,u.service_generation,u.created_at,u.archived_at,
 (SELECT name FROM v2_plan WHERE id=u.plan_id) AS plan_name,
 (SELECT name FROM v2_server_group WHERE id=u.group_id) AS group_name,
 ${adminOnlineCount} AS online_count`;

export function adminUserFilters(search: string, serialized: string) {
  let rawFilters: unknown;
  try {
    rawFilters = JSON.parse(serialized);
  } catch {
    throw new ApiError(422, "筛选条件格式无效");
  }
  const filters = userFiltersInput.parse(rawFilters);
  const conditions: string[] = [];
  const bindings: (string | number)[] = [];
  if (search) {
    conditions.push("instr(lower(u.email),lower(?))>0");
    bindings.push(search);
  }
  const operators = { eq: "=", gt: ">", lt: "<" } as const;
  for (const filter of filters) {
    const column =
      filter.field === "online_count"
        ? adminOnlineCount
        : filter.field === "total_used"
          ? "(u.u+u.d)"
          : `u.${filter.field}`;
    conditions.push(
      filter.operator === "contains"
        ? `instr(lower(${column}),lower(?))>0`
        : `${column} ${operators[filter.operator]} ?`,
    );
    bindings.push(filter.value);
  }
  return { conditions, bindings };
}

/** Both single edits and creation batches apply the same entitlement and capacity rules. */
export function applyServiceChangeSql(input: string) {
  return `WITH input AS (
    ${input}
  ), change AS (
    SELECT i.*,${snapshot} AS before_json,
      (i.plan_id=u.plan_id AND i.reset_policy=u.reset_policy AND i.reset_usage=0 AND u.next_reset_at IS NOT NULL AND (u.expired_at IS NULL OR u.expired_at>i.created_at)) AS keep_schedule
    FROM input i JOIN v2_user u ON u.id=i.user_id
  ), scheduled AS (
    SELECT change.*,CASE WHEN plan_id IS NULL OR reset_policy='never' OR expired_at<=created_at THEN NULL
      WHEN keep_schedule THEN json_extract(before_json,'$.next_reset_at')
      WHEN reset_policy='first_day_month' THEN unixepoch(created_at,'unixepoch','start of month','+1 month')
      WHEN reset_policy='first_day_year' THEN unixepoch(created_at,'unixepoch','start of year','+1 year')
      WHEN reset_policy='yearly' THEN unixepoch(created_at,'unixepoch','+1 year','floor')
      ELSE unixepoch(created_at,'unixepoch','+1 month','floor') END AS next_reset_at
    FROM change
  ) INSERT INTO user_service_change(user_id,actor_id,request_id,request_json,expected_version,note,
    plan_id,group_id,transfer_enable,expired_at,speed_limit,device_limit,reset_policy,reset_usage,before_json,after_json,created_at)
  SELECT user_id,actor_id,request_id,request_json,expected_version,note,plan_id,group_id,transfer_enable,
    expired_at,speed_limit,device_limit,reset_policy,reset_usage,before_json,
    json_object('plan_id',plan_id,'group_id',group_id,'transfer_enable',transfer_enable,'expired_at',expired_at,
      'speed_limit',speed_limit,'device_limit',device_limit,'reset_traffic_method',reset_policy,
      'u',CASE WHEN reset_usage=1 THEN 0 ELSE json_extract(before_json,'$.u') END,
      'd',CASE WHEN reset_usage=1 THEN 0 ELSE json_extract(before_json,'$.d') END,
      'traffic_epoch',json_extract(before_json,'$.traffic_epoch')+reset_usage,
      'reset_day',CASE WHEN next_reset_at IS NULL THEN NULL WHEN keep_schedule THEN json_extract(before_json,'$.reset_day') ELSE CAST(strftime('%d',created_at,'unixepoch') AS INTEGER) END,
      'reset_month',CASE WHEN next_reset_at IS NULL THEN NULL WHEN keep_schedule THEN json_extract(before_json,'$.reset_month') ELSE CAST(strftime('%m',created_at,'unixepoch') AS INTEGER) END,
      'next_reset_at',next_reset_at,'service_generation',json_extract(before_json,'$.service_generation')+1,
      'service_started_at',created_at,'config_version',expected_version+1),created_at
    FROM scheduled WHERE TRUE ON CONFLICT(request_id) DO NOTHING`;
}

const accountInput = z.strictObject({
  id,
  config_version: safeInt.min(1),
  email: emailAddress,
  remarks: z
    .string()
    .trim()
    .max(2000)
    .refine((value) => !value.includes("\0")),
});
const banInput = z.strictObject({ id, banned: z.boolean() });
const serviceInput = z
  .strictObject({
    id,
    config_version: safeInt.min(1),
    request_id: z.uuid(),
    note: z.string().trim().min(5).max(500),
    plan_id: id.nullable(),
    group_id: id.nullable(),
    transfer_enable: safeInt,
    expired_at: safeInt.max(253402300799).nullable(),
    speed_limit: safeInt.max(100000),
    device_limit: safeInt.max(10000),
    reset_traffic_method: resetPolicy,
    reset_usage: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (v.plan_id === null) {
      if (
        v.group_id !== null ||
        v.transfer_enable !== 0 ||
        v.expired_at !== 0 ||
        v.speed_limit !== 0 ||
        v.device_limit !== 0 ||
        v.reset_traffic_method !== "never" ||
        !v.reset_usage
      )
        ctx.addIssue({
          code: "custom",
          message:
            "撤销权益必须清空权限组、额度和限额，设置到期时间为 0、不重置策略并清零流量",
        });
    } else if (v.group_id === null) {
      ctx.addIssue({
        code: "custom",
        path: ["group_id"],
        message: "套餐权益必须指定权限组",
      });
    }
    if (v.expired_at === null && v.reset_traffic_method !== "never")
      ctx.addIssue({
        code: "custom",
        path: ["reset_traffic_method"],
        message: "不限时权益必须使用不自动重置策略",
      });
    if (v.expired_at !== null && v.expired_at > now() + 3155760000)
      ctx.addIssue({
        code: "custom",
        path: ["expired_at"],
        message: "有效期不能超过未来 100 年",
      });
  });

const snapshot = `json_object('plan_id',u.plan_id,'group_id',u.group_id,'transfer_enable',u.transfer_enable,
 'expired_at',u.expired_at,'speed_limit',u.speed_limit,'device_limit',u.device_limit,
 'reset_traffic_method',u.reset_policy,'u',u.u,'d',u.d,'traffic_epoch',u.traffic_epoch,
 'reset_day',u.reset_day,'reset_month',u.reset_month,'next_reset_at',u.next_reset_at,
 'service_generation',u.service_generation,'service_started_at',u.service_started_at,
 'config_version',u.config_version)`;

const serviceSnapshotFields = new Set([
  "plan_id",
  "group_id",
  "transfer_enable",
  "expired_at",
  "speed_limit",
  "device_limit",
  "reset_traffic_method",
  "u",
  "d",
  "traffic_epoch",
  "reset_day",
  "reset_month",
  "next_reset_at",
  "service_generation",
  "service_started_at",
  "config_version",
]);
function serviceSnapshot(value: string) {
  const parsed = JSON.parse(value) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(parsed).filter(([key]) => serviceSnapshotFields.has(key)),
  );
}

export const userAdminRoutes = new Hono<AppEnv>();
userAdminRoutes.post("/user/resetPassword", async (c) => {
  const value = await body(
    c,
    z.strictObject({
      id,
      password: z.string().min(12).max(128),
    }),
  );
  if (new TextEncoder().encode(value.password).length > 128)
    throw new ApiError(422, "密码 UTF-8 长度不能超过 128 字节");
  const d = db(c.env);
  const target = await d.first<{
    is_admin: number;
    archived_at: number | null;
  }>("SELECT is_admin,archived_at FROM v2_user WHERE id=?", [value.id]);
  if (!target) throw new ApiError(404, "用户不存在");
  if (target.is_admin || target.archived_at !== null)
    throw new ApiError(409, "管理员或已归档用户不能进行此操作");
  const passwordHash = hash_password(
    value.password,
    crypto.getRandomValues(new Uint8Array(16)),
  );
  const result = await d.batch([
    d.statement(
      "UPDATE v2_user SET password=?,updated_at=unixepoch() WHERE id=? AND is_admin=0 AND archived_at IS NULL RETURNING id",
      [passwordHash, value.id],
    ),
    d.statement(
      "DELETE FROM sessions WHERE user_id=? AND EXISTS(SELECT 1 FROM v2_user WHERE id=? AND password=? AND is_admin=0 AND archived_at IS NULL)",
      [value.id, value.id, passwordHash],
    ),
    d.statement(
      "INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,'user.reset_password',?,'{}' WHERE EXISTS(SELECT 1 FROM v2_user WHERE id=? AND password=? AND is_admin=0 AND archived_at IS NULL)",
      [c.get("user").id, String(value.id), value.id, passwordHash],
    ),
  ]);
  if (!result[0]?.results.length)
    throw new ApiError(409, "用户状态已改变，请刷新后重试");
  return c.json({ data: true });
});
userAdminRoutes.get("/user/fetch", async (c) => {
  const input = z
    .strictObject({
      search: z.string().max(100).default(""),
      page: z.coerce.number().int().min(1).max(1000000).default(1),
      per_page: z.coerce
        .number()
        .refine((n) => [20, 50, 100].includes(n))
        .default(20),
      sort: z
        .enum([
          "id",
          "online_count",
          "banned",
          "total_used",
          "transfer_enable",
          "expired_at",
          "created_at",
        ])
        .default("id"),
      direction: z.enum(["asc", "desc"]).default("desc"),
      filters: z.string().max(8192).default("[]"),
    })
    .parse(c.req.query());
  const sort =
    input.sort === "total_used"
      ? "(u.u+u.d)"
      : input.sort === "online_count"
        ? "online_count"
        : `u.${input.sort}`;
  const { conditions, bindings } = adminUserFilters(
    input.search,
    input.filters,
  );
  const source =
    "FROM v2_user u" +
    (conditions.length ? " WHERE " + conditions.join(" AND ") : "");
  const d = db(c.env);
  const [rows, count] = await d.batch([
    d.statement(
      `SELECT ${adminUserFields} ${source} ORDER BY ${sort} ${input.direction},u.id DESC LIMIT ? OFFSET ?`,
      [...bindings, input.per_page, (input.page - 1) * input.per_page],
    ),
    d.statement(`SELECT COUNT(*) AS total ${source}`, bindings),
  ]);
  return c.json({
    data: {
      items: rows?.results ?? [],
      total: Number(
        (count?.results[0] as { total: number } | undefined)?.total ?? 0,
      ),
      page: input.page,
      per_page: input.per_page,
    },
  });
});
userAdminRoutes.get("/user/subscriptionUrl", async (c) => {
  const user = await db(c.env).first<{ token: string }>(
    "SELECT token FROM v2_user WHERE id=? AND archived_at IS NULL",
    [queryId(c)],
  );
  if (!user) throw new ApiError(404, "用户不存在或已归档");
  const site = c.get("site");
  c.header("Cache-Control", "private, no-store");
  return c.json({
    data: subscriptionUrl(site.api_url, user.token, site.subscribe_path),
  });
});
userAdminRoutes.get("/stat/getStatUser", async (c) => {
  const userId = queryId(c, "user_id");
  const { page, page_size } = z
    .object({
      page: z.coerce.number().int().min(1).max(1000000).default(1),
      page_size: z.coerce.number().int().min(1).max(100).default(10),
    })
    .parse(c.req.query());
  const group = "FROM user_traffic_daily WHERE user_id=? GROUP BY day,rate_bps";
  const d = db(c.env);
  const [items, count] = await d.batch([
    d.statement(
      `SELECT day AS record_at,rate_bps/10000.0 AS server_rate,SUM(raw_u) AS raw_u,SUM(raw_d) AS raw_d,SUM(u) AS u,SUM(d) AS d ${group}
      ORDER BY day DESC,rate_bps LIMIT ? OFFSET ?`,
      [userId, page_size, (page - 1) * page_size],
    ),
    d.statement(`SELECT COUNT(*) AS total FROM (SELECT 1 ${group})`, [userId]),
  ]);
  return c.json({
    data: {
      items: items!.results,
      total: (count!.results[0] as { total: number }).total,
    },
  });
});
userAdminRoutes.get("/user/detail", async (c) => {
  const row = await db(c.env).first(
    `SELECT ${adminUserFields} FROM v2_user u WHERE u.id=?`,
    [queryId(c)],
  );
  if (!row) throw new ApiError(404, "用户不存在");
  return c.json({ data: row });
});
userAdminRoutes.get("/user/serviceHistory", async (c) => {
  const uid = queryId(c),
    d = db(c.env);
  if (!(await d.first("SELECT id FROM v2_user WHERE id=?", [uid])))
    throw new ApiError(404, "用户不存在");
  const rows = await d.all<{
    id: number;
    user_id: number;
    actor_id: number;
    request_id: string;
    note: string;
    before_json: string;
    after_json: string;
    created_at: number;
  }>(
    `SELECT id,user_id,actor_id,request_id,note,before_json,after_json,created_at
    FROM user_service_change WHERE user_id=? ORDER BY id DESC LIMIT 50 OFFSET ?`,
    [uid, page(c)],
  );
  return c.json({
    data: rows.map(({ before_json, after_json, ...row }) => ({
      ...row,
      before: serviceSnapshot(before_json),
      after: serviceSnapshot(after_json),
    })),
  });
});
userAdminRoutes.post("/user/update", async (c) => {
  const v = await body(c, z.union([accountInput, banInput, serviceInput])),
    d = db(c.env);
  if ("email" in v) {
    if (reservedAdministratorEmail(c.env) === v.email)
      throw new ApiError(409, "该邮箱已预留给管理员");
    const condition =
      "id=? AND config_version=? AND is_admin=0 AND archived_at IS NULL";
    const row = [v.id, v.config_version];
    // All statements check the same version within one transaction. A failed
    // rename also rolls back the audit and any session revocation.
    const results = await d.batch([
      d.statement(
        `DELETE FROM sessions WHERE user_id=? AND EXISTS(SELECT 1 FROM v2_user WHERE ${condition} AND email<>?)`,
        [v.id, ...row, v.email],
      ),
      d.statement(
        `INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,'user.edit',CAST(id AS TEXT),json_object('email_changed',email<>?) FROM v2_user WHERE ${condition}`,
        [c.get("user").id, v.email, ...row],
      ),
      d.statement(
        `UPDATE v2_user SET email=?,remarks=?,updated_at=unixepoch(),config_version=config_version+1 WHERE ${condition} RETURNING id`,
        [v.email, v.remarks, ...row],
      ),
    ]);
    if (!results[2]?.results.length)
      throw new ApiError(409, "用户信息已变化或该账号不能编辑，请刷新后重试");
    return c.json({ data: true });
  }
  if ("banned" in v) {
    if (v.id === c.get("user").id)
      throw new ApiError(409, "不能封禁当前管理员");
    const target = await d.first<{
      is_admin: number;
      archived_at: number | null;
    }>("SELECT is_admin,archived_at FROM v2_user WHERE id=?", [v.id]);
    if (!target) throw new ApiError(404, "用户不存在");
    if (target.is_admin || target.archived_at !== null)
      throw new ApiError(
        409,
        "管理员或已归档用户不能进行此操作",
        "user_changed",
      );
    await d.batch([
      d.statement(
        "UPDATE v2_user SET banned=?,config_version=config_version+1,updated_at=unixepoch() WHERE id=? AND is_admin=0 AND archived_at IS NULL",
        [Number(v.banned), v.id],
      ),
      d.statement("DELETE FROM sessions WHERE user_id=?", [v.id]),
      audit(c.env, c.get("user").id, "user.ban", String(v.id), {
        banned: v.banned,
      }),
    ]);
    return c.json({ data: true });
  }
  // Compute both snapshots from the live row in the INSERT transaction. Traffic
  // may change after an HTTP read, so preserving usage must never write it back.
  // Replays reach ON CONFLICT before the trigger applies any mutation.
  const request = JSON.stringify(v);
  await d.run(
    applyServiceChangeSql(`SELECT ? AS user_id,? AS actor_id,? AS request_id,? AS request_json,? AS expected_version,
      ? AS note,? AS plan_id,? AS group_id,? AS transfer_enable,? AS expired_at,? AS speed_limit,
      ? AS device_limit,? AS reset_policy,? AS reset_usage,unixepoch() AS created_at`),
    [
      v.id,
      c.get("user").id,
      v.request_id,
      request,
      v.config_version,
      v.note,
      v.plan_id,
      v.group_id,
      v.transfer_enable,
      v.expired_at,
      v.speed_limit,
      v.device_limit,
      v.reset_traffic_method,
      Number(v.reset_usage),
    ],
  );
  const event = await d.first<{ actor_id: number; request_json: string }>(
    "SELECT actor_id,request_json FROM user_service_change WHERE request_id=?",
    [v.request_id],
  );
  if (!event) throw new ApiError(404, "用户不存在");
  if (event.actor_id !== c.get("user").id || event.request_json !== request)
    throw new ApiError(
      409,
      "请求编号已被其他权益变更使用",
      "service_request_conflict",
    );
  return c.json({ data: true });
});
