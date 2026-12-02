import { Hono } from "hono";
import { z } from "zod";
import { reservedAdministratorEmail } from "./bootstrap-admin";
import { hash_initial_password } from "@xboard/wasm/worker";
import {
  generateUsersInput,
  subscriptionUrl,
  userFiltersInput,
  batchUpdateUsersInput,
  singleUserOperationInput,
} from "@xboard/contracts";
import type { AppEnv } from "../env";
import { ApiError, body, db, digest, randomToken } from "../lib";
import { applyServiceChangeSql, adminUserFilters } from "./user-admin";

export const userOperationsAdminRoutes = new Hono<AppEnv>();
function operationError(error: unknown): never {
  const text = error instanceof Error ? error.message : "";
  if (/user_operation_conflict/.test(text))
    throw new ApiError(409, "请求编号已被其它操作使用", "request_id_conflict");
  if (/user_operation_changed|user_archived/.test(text))
    throw new ApiError(
      409,
      "用户已变更、已归档或属于管理员，请刷新后重试",
      "user_changed",
    );
  if (/UNIQUE constraint failed: v2_user.email/.test(text))
    throw new ApiError(409, "邮箱已存在，整批未创建", "email_exists");
  throw error;
}

userOperationsAdminRoutes.post("/user/generate", async (c) => {
  const input = await body(c, generateUsersInput);
  const { password, request_id = crypto.randomUUID(), ...fields } = input;
  const d = db(c.env);
  const actor = c.get("user").id,
    owner = crypto.randomUUID();
  // Keep a slow, per-request password fingerprint out of the audit log.
  const salt = Uint8Array.from(
    request_id.replaceAll("-", "").match(/../g)!,
    (v) => parseInt(v, 16),
  );
  const fingerprint = password ? hash_initial_password(password, salt) : "";
  const hash = await digest(JSON.stringify({ ...fields, fingerprint }));
  const previous = await d.first<{
    actor_id: number;
    kind: string;
    request_hash: string;
  }>("SELECT actor_id,kind,request_hash FROM admin_user_operation WHERE id=?", [
    request_id,
  ]);
  if (
    previous &&
    (previous.actor_id !== actor ||
      previous.kind !== "create" ||
      previous.request_hash !== hash)
  )
    throw new ApiError(409, "请求编号已被其它操作使用", "request_id_conflict");
  let first = false;
  if (!previous) {
    if (
      input.plan_id !== null &&
      !(await d.first("SELECT id FROM v2_plan WHERE id=?", [input.plan_id]))
    )
      throw new ApiError(422, "订阅计划不存在");
    const accounts = [];
    const seen = new Set<string>();
    const reserved = reservedAdministratorEmail(c.env);
    for (let i = 1; i <= (input.generate_count ?? 1); i++) {
      let prefix = input.email_prefix;
      if (!prefix) {
        do {
          const bytes = crypto.getRandomValues(new Uint8Array(6));
          prefix = Array.from(bytes, (value) => (value % 36).toString(36)).join(
            "",
          );
        } while (seen.has(prefix));
        seen.add(prefix);
      } else if (input.generate_count) prefix += "_" + i;
      const email = prefix + "@" + input.email_suffix;
      if (email === reserved)
        throw new ApiError(409, "该邮箱已预留给管理员", "email_reserved");
      accounts.push({
        email,
        hash: hash_initial_password(
          password || email,
          crypto.getRandomValues(new Uint8Array(16)),
        ),
        uuid: crypto.randomUUID(),
        token: randomToken(),
      });
    }
    const statements = [
      d.statement(
        "INSERT INTO admin_user_operation(id,actor_id,kind,request_hash,owner,note) VALUES(?,?,'create',?,?,'管理员创建用户') ON CONFLICT(id) DO NOTHING",
        [request_id, actor, hash, owner],
      ),
    ];
    // Small JSON bindings keep a 500-account batch within D1 statement limits.
    for (let offset = 0; offset < accounts.length; offset += 50) {
      const batch = accounts.slice(offset, offset + 50);
      statements.push(
        d.statement(
          `INSERT INTO v2_user(email,password,uuid,token,expired_at,reset_policy)
         SELECT j.value->>'email',j.value->>'hash',j.value->>'uuid',j.value->>'token',?,'never'
         FROM json_each(?) j WHERE EXISTS(SELECT 1 FROM admin_user_operation WHERE id=? AND owner=?)`,
          [input.expired_at, JSON.stringify(batch), request_id, owner],
        ),
        d.statement(
          `INSERT INTO admin_user_operation_item(operation_id,user_id,expected_version)
         SELECT ?,u.id,1 FROM json_each(?) j JOIN v2_user u ON u.uuid=j.value
         WHERE EXISTS(SELECT 1 FROM admin_user_operation WHERE id=? AND owner=?)`,
          [
            request_id,
            JSON.stringify(batch.map((row) => row.uuid)),
            request_id,
            owner,
          ],
        ),
      );
    }
    if (input.plan_id !== null) {
      statements.push(
        d.statement(
          applyServiceChangeSql(`
        SELECT i.user_id,op.actor_id,u.uuid AS request_id,json_object('operation',op.id,'plan_id',?) AS request_json,
         i.expected_version,op.note,? AS plan_id,p.group_id,p.transfer_enable,u.expired_at,p.speed_limit,p.device_limit,
         CASE WHEN u.expired_at IS NULL THEN 'never' WHEN p.reset_policy='inherit'
          THEN COALESCE((SELECT json_extract(value,'$') FROM v2_settings WHERE key='reset_traffic_method'),'first_day_month')
          ELSE p.reset_policy END AS reset_policy,0 AS reset_usage,unixepoch() AS created_at
        FROM admin_user_operation op JOIN admin_user_operation_item i ON op.id=i.operation_id
        JOIN v2_user u ON u.id=i.user_id LEFT JOIN v2_plan p ON p.id=?
        WHERE op.id=? AND op.owner=?`),
          [input.plan_id, input.plan_id, input.plan_id, request_id, owner],
        ),
      );
    }
    try {
      const result = await d.batch(statements);
      first = result[0]?.meta.changes === 1;
    } catch (error) {
      operationError(error);
    }
  }
  const rows = await d.all<{
    id: number;
    email: string;
    expired_at: number | null;
    created_at: number;
    uuid: string;
    token: string;
  }>(
    "SELECT u.id,u.email,u.expired_at,u.created_at,u.uuid,u.token FROM admin_user_operation_item i JOIN v2_user u ON u.id=i.user_id WHERE i.operation_id=? ORDER BY u.id",
    [request_id],
  );
  const site = c.get("site");
  const users = rows.map(
    ({ id, email, expired_at, created_at, uuid, token }) =>
      first
        ? {
            id,
            email,
            password: password || email,
            expired_at,
            created_at,
            uuid,
            subscribe_url: subscriptionUrl(
              site.api_url,
              token,
              site.subscribe_path,
            ),
          }
        : { id, email },
  );
  c.header("Cache-Control", "private, no-store");
  if (input.download_csv && first) {
    csvHeaders(c);
    return c.body(
      "\ufeff" +
        csvRow(["账号", "密码", "过期时间", "UUID", "创建时间", "订阅地址"]) +
        users
          .map((user) =>
            csvRow([
              user.email,
              user.password,
              csvDate(user.expired_at ?? null),
              user.uuid,
              csvDate(user.created_at!),
              user.subscribe_url,
            ]),
          )
          .join(""),
      201,
    );
  }
  return c.json(
    { data: { users, credentials_available: first, replayed: !first } },
    first ? 201 : 200,
  );
});

async function perform(
  c: Parameters<typeof body>[0],
  value: {
    request_id: string;
    note: string;
    users: Array<{ id: number; config_version: number }>;
  },
  kind: "ban" | "unban" | "archive" | "reset_subscription",
) {
  const d = db(c.env),
    actor = c.get("user").id,
    owner = crypto.randomUUID(),
    hash = await digest(JSON.stringify({ kind, ...value }));
  const statements = [
    d.statement(
      "INSERT INTO admin_user_operation(id,actor_id,kind,request_hash,owner,note) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
      [value.request_id, actor, kind, hash, owner, value.note],
    ),
  ];
  for (const user of value.users) {
    statements.push(
      d.statement(
        "INSERT INTO admin_user_operation_item(operation_id,user_id,expected_version) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM admin_user_operation WHERE id=? AND owner=?)",
        [
          value.request_id,
          user.id,
          user.config_version,
          value.request_id,
          owner,
        ],
      ),
    );
    if (kind === "archive" || kind === "reset_subscription")
      statements.push(
        d.statement(
          "UPDATE v2_user SET token=?,uuid=? WHERE id=? AND EXISTS(SELECT 1 FROM admin_user_operation WHERE id=? AND owner=?)",
          [
            randomToken(),
            crypto.randomUUID(),
            user.id,
            value.request_id,
            owner,
          ],
        ),
      );
  }
  try {
    await d.batch(statements);
  } catch (error) {
    operationError(error);
  }
  const saved = await d.first<{ owner: string }>(
    "SELECT owner FROM admin_user_operation WHERE id=?",
    [value.request_id],
  );
  return c.json({
    data: {
      user_ids: value.users.map((user) => user.id),
      replayed: saved?.owner !== owner,
    },
  });
}
userOperationsAdminRoutes.post("/user/batchUpdate", async (c) => {
  const value = await body(c, batchUpdateUsersInput);
  return perform(
    c,
    { request_id: value.request_id, note: value.note, users: value.users },
    value.banned ? "ban" : "unban",
  );
});
for (const [path, kind] of [
  ["/user/archive", "archive"],
  ["/user/resetSubscription", "reset_subscription"],
] as const) {
  userOperationsAdminRoutes.post(path, async (c) => {
    const value = await body(c, singleUserOperationInput);
    return perform(
      c,
      {
        request_id: value.request_id,
        note: value.note,
        users: [{ id: value.id, config_version: value.config_version }],
      },
      kind,
    );
  });
}

/** Every field is quoted; text that spreadsheets may execute is prefixed with an apostrophe. */
function csv(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[\s\u0000-\u001f]*[=+@-]|^[\t\r\n]/u.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
function csvRow(values: unknown[]): string {
  return values.map(csv).join(",") + "\r\n";
}
function csvDate(seconds: number | null): string {
  return seconds === null
    ? "长期有效"
    : new Date(seconds * 1000).toISOString().slice(0, 19).replace("T", " ");
}
function csvHeaders(c: Parameters<typeof body>[0]) {
  c.header("Content-Type", "text/csv; charset=utf-8");
  c.header("Content-Disposition", 'attachment; filename="users.csv"');
  c.header("Cache-Control", "private, no-store");
}
const exportUsers = z.strictObject({
  scope: z.enum(["all", "selected", "filtered"]),
  user_ids: z.array(z.number().int().positive()).max(1000).default([]),
  search: z.string().max(100).default(""),
  filters: userFiltersInput.default([]),
});
userOperationsAdminRoutes.post("/user/dumpCSV", async (c) => {
  const input = await body(c, exportUsers),
    d = db(c.env);
  if (input.scope === "selected" && !input.user_ids.length)
    throw new ApiError(422, "请选择要导出的用户");
  const filtered = input.scope === "filtered";
  const { conditions, bindings } = adminUserFilters(
    filtered ? input.search : "",
    JSON.stringify(filtered ? input.filters : []),
  );
  if (input.scope === "selected") {
    conditions.push("u.id IN (SELECT value FROM json_each(?))");
    bindings.push(JSON.stringify(input.user_ids));
  }
  conditions.push("u.id>?", "u.id<=?");
  const max = await d.first<{ id: number }>(
    "SELECT COALESCE(MAX(id),0) AS id FROM v2_user",
  );
  const site = c.get("site");
  const encoder = new TextEncoder();
  let cursor = 0;
  csvHeaders(c);
  return c.body(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            "\ufeff" +
              csvRow([
                "邮箱",
                "总流量",
                "剩余流量",
                "套餐到期时间",
                "订阅计划",
                "订阅地址",
              ]),
          ),
        );
      },
      async pull(controller) {
        const rows = await d.all<{
          id: number;
          email: string;
          transfer_enable: number;
          remaining: number;
          expired_at: number | null;
          plan: string;
          token: string;
        }>(
          `SELECT u.id,u.email,u.transfer_enable,MAX(0,u.transfer_enable-u.u-u.d) AS remaining,u.expired_at,
          COALESCE((SELECT name FROM v2_plan WHERE id=u.plan_id),'无订阅') AS plan,u.token
         FROM v2_user u WHERE ${conditions.join(" AND ")} ORDER BY u.id LIMIT 500`,
          [...bindings, cursor, max?.id ?? 0],
        );
        if (rows.length) {
          controller.enqueue(
            encoder.encode(
              rows
                .map((row) =>
                  csvRow([
                    row.email,
                    trafficSize(row.transfer_enable),
                    trafficSize(row.remaining),
                    csvDate(row.expired_at),
                    row.plan,
                    subscriptionUrl(
                      site.api_url,
                      row.token,
                      site.subscribe_path,
                    ),
                  ]),
                )
                .join(""),
            ),
          );
          cursor = rows[rows.length - 1]!.id;
        }
        if (rows.length < 500 || cursor === max?.id) controller.close();
      },
    }),
  );
});
function trafficSize(bytes: number) {
  const unit =
    bytes > 1024 ** 3 ? 3 : bytes > 1024 ** 2 ? 2 : bytes > 1024 ? 1 : 0;
  return (
    Number((bytes / 1024 ** unit).toFixed(2)) +
    " " +
    ["B", "KB", "MB", "GB"][unit]
  );
}

function day(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new ApiError(422, "日期必须采用 YYYY-MM-DD（UTC）");
  const time = Date.parse(value + "T00:00:00Z") / 1000;
  if (
    !Number.isSafeInteger(time) ||
    time < 0 ||
    new Date(time * 1000).toISOString().slice(0, 10) !== value
  )
    throw new ApiError(422, "日期无效");
  return time;
}
userOperationsAdminRoutes.get("/stat/ranking", async (c) => {
  const today = Math.floor(Date.now() / 86400000) * 86400,
    end = day(c.req.query("end"), today),
    start = day(c.req.query("start"), end - 29 * 86400);
  if (end < start || end - start > 365 * 86400)
    throw new ApiError(422, "统计区间必须为 1–366 天");
  const kind = c.req.query("kind") ?? "user",
    page = Number(c.req.query("page") ?? 1);
  if (
    !["user", "node"].includes(kind) ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 10000
  )
    throw new ApiError(422, "统计类型或页码无效");
  const d = db(c.env),
    user = kind === "user";
  const [rows, days] = await Promise.all([
    d.all<Record<string, string | number>>(
      `SELECT t.${user ? "user_id" : "node_id"} AS id,${user ? "u.email" : "s.name"} AS name,SUM(t.u) AS u,SUM(t.d) AS d,SUM(t.raw_u) AS raw_u,SUM(t.raw_d) AS raw_d,SUM(t.raw_u+t.raw_d) AS raw_total,SUM(t.u+t.d) AS total
      FROM user_traffic_daily t JOIN ${user ? "v2_user u ON u.id=t.user_id" : "v2_server s ON s.id=t.node_id"}
      WHERE t.day>=? AND t.day<? GROUP BY t.${user ? "user_id" : "node_id"} ORDER BY total DESC,id ASC LIMIT 50 OFFSET ?`,
      [start, end + 86400, (page - 1) * 50],
    ),
    d.all<Record<string, number>>(
      "SELECT day,SUM(u) AS u,SUM(d) AS d FROM user_traffic_daily WHERE day>=? AND day<? GROUP BY day ORDER BY day",
      [start, end + 86400],
    ),
  ]);
  if (
    [...rows, ...days].some((row) =>
      Object.values(row).some(
        (value) => typeof value === "number" && !Number.isSafeInteger(value),
      ),
    )
  )
    throw new ApiError(422, "区间累计量超过可安全表示的整数，请缩小日期范围");
  return c.json({
    data: {
      kind,
      start: new Date(start * 1000).toISOString().slice(0, 10),
      end: new Date(end * 1000).toISOString().slice(0, 10),
      page,
      rows,
      days,
    },
  });
});
