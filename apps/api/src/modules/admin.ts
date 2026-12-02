import { noticeAdminRoutes } from "./notice-admin";
import { Hono } from "hono";
import { readProtocolSettings } from "../lib/node-protocol";
import { z } from "zod";
import {
  id,
  serverGroupName,
  planInput,
  resetPolicy,
  serverInput,
  ss2022Cipher,
  tlsDnsName,
  VLESS_MAX_KEYS,
  vlessKeyTypes,
  serverPushInterval,
  serverPullInterval,
  siteSettingsInput,
  siteBrandingFields,
  siteBrandingInput,
} from "@xboard/contracts";
import type { ServerRow } from "@xboard/database";
import type { AppEnv } from "../env";
import {
  ApiError,
  audit,
  body,
  db,
  digest,
  page,
  randomToken,
  settings,
} from "../lib";
import { intervalSettings } from "../lib/node-intervals";
import { registrationConfigFields, registrationPolicy } from "./registration";
import { plans } from "./catalog";
import { encodeBase64, realityKeys, vlessKeys } from "../lib/node-keys";
import { echKeys } from "../lib/advanced-tls";

import { saveNode } from "./node-admin";

export const adminRoutes = new Hono<AppEnv>();
adminRoutes.get("/stat/overview", async (c) =>
  c.json({
    data: await db(c.env).first(`SELECT
  (SELECT COUNT(*) FROM v2_user) AS users,
  (SELECT COUNT(*) FROM v2_user WHERE banned=0 AND plan_id IS NOT NULL AND (expired_at IS NULL OR expired_at>unixepoch())) AS active_users,
  (SELECT COUNT(*) FROM v2_server WHERE enabled=1 AND deleted_at IS NULL AND parent_id IS NULL) AS servers,
  (SELECT COUNT(*) FROM node_status n JOIN v2_server s ON s.id=n.node_id WHERE s.enabled=1 AND s.deleted_at IS NULL AND s.parent_id IS NULL AND n.last_seen_at>unixepoch()-180) AS online_servers,
  (SELECT COUNT(*) FROM v2_plan) AS plans,
  (SELECT COUNT(*) FROM renewal_redemption WHERE created_at>=unixepoch()/86400*86400) AS renewals_today,
  (SELECT COUNT(DISTINCT o.user_id) FROM online_device o JOIN v2_server s ON s.id=o.node_id JOIN v2_user u ON u.id=o.user_id
   JOIN server_group_members g ON g.server_id=o.node_id AND g.group_id=u.group_id
   WHERE s.enabled=1 AND s.deleted_at IS NULL AND s.parent_id IS NULL AND o.seen_at>unixepoch()-180 AND u.banned=0
   AND u.plan_id IS NOT NULL AND (u.expired_at IS NULL OR u.expired_at>unixepoch()) AND u.u<u.transfer_enable-u.d) AS online_users,
  (SELECT COALESCE(SUM(u+d),0) FROM user_traffic_daily WHERE day=unixepoch()/86400*86400) AS today_traffic`),
  }),
);
adminRoutes.get("/plan/fetch", async (c) =>
  c.json({
    data: await plans(c.env, {
      admin: true,
      offset: c.req.query("all") === "1" ? null : page(c),
      search: z
        .string()
        .trim()
        .max(100)
        .parse(c.req.query("search") ?? ""),
    }),
  }),
);
adminRoutes.post("/plan/save", async (c) => {
  const v = await body(c, planInput),
    d = db(c.env);
  await d.batch([
    d.statement(
      `INSERT INTO v2_plan(id,name,content,tags,group_id,transfer_enable,speed_limit,device_limit,renew,sort,reset_policy,capacity_limit)
   VALUES(?,?,?,COALESCE(?,'[]'),?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,content=excluded.content,tags=COALESCE(?,v2_plan.tags),group_id=excluded.group_id,transfer_enable=excluded.transfer_enable,speed_limit=excluded.speed_limit,device_limit=excluded.device_limit,reset_policy=excluded.reset_policy,renew=excluded.renew,sort=excluded.sort,capacity_limit=excluded.capacity_limit,updated_at=unixepoch()`,
      [
        v.id ?? null,
        v.name,
        v.content,
        v.tags === undefined ? null : JSON.stringify(v.tags),
        v.group_id,
        v.transfer_enable,
        v.speed_limit,
        v.device_limit,
        Number(v.renew),
        v.sort,
        v.reset_traffic_method,
        v.capacity_limit,
        v.tags === undefined ? null : JSON.stringify(v.tags),
      ],
    ),
    audit(c.env, c.get("user").id, "plan.save", String(v.id ?? v.name)),
  ]);
  return c.json({ data: true });
});
adminRoutes.get("/server/group/fetch", async (c) => {
  const d = db(c.env);
  if (c.req.query("details") === "1") {
    const query = z
      .strictObject({
        details: z.literal("1"),
        search: z.string().trim().max(100).default(""),
        sort: z
          .enum(["id", "name", "users_count", "server_count"])
          .default("id"),
        direction: z.enum(["asc", "desc"]).default("desc"),
        page: z.coerce.number().int().min(1).max(1_000_000).default(1),
        page_size: z.coerce.number().int().min(1).max(500).default(10),
      })
      .parse(c.req.query());
    const where =
      "FROM v2_server_group g WHERE instr(lower(g.name),lower(?))>0";
    const order = query.sort === "name" ? "g.name COLLATE NOCASE" : query.sort;
    const [rows, count] = await d.batch([
      d.statement(
        `SELECT g.id,g.name,
        (SELECT COUNT(*) FROM v2_user u WHERE u.group_id=g.id AND u.archived_at IS NULL) AS users_count,
        (SELECT COUNT(*) FROM server_group_members m JOIN v2_server s ON s.id=m.server_id
          WHERE m.group_id=g.id AND s.deleted_at IS NULL) AS server_count
        ${where} ORDER BY ${order} ${query.direction},g.id DESC LIMIT ? OFFSET ?`,
        [query.search, query.page_size, (query.page - 1) * query.page_size],
      ),
      d.statement(`SELECT COUNT(*) AS total ${where}`, [query.search]),
    ]);
    return c.json({
      data: {
        items: rows!.results,
        total: (count!.results[0] as { total: number }).total,
        page: query.page,
        per_page: query.page_size,
      },
    });
  }
  const all = c.req.query("all") === "1";
  const rows = await d.all(
    "SELECT * FROM v2_server_group ORDER BY id LIMIT ? OFFSET ?",
    [all ? 2001 : 50, all ? 0 : page(c)],
  );
  if (rows.length > 2000)
    throw new ApiError(413, "分组数量超过目录上限，请使用分页查询");
  return c.json({ data: rows });
});
adminRoutes.post("/server/group/save", async (c) => {
  const v = await body(
    c,
    z
      .object({
        id: id.optional(),
        name: serverGroupName,
        previous_name: serverGroupName.optional(),
      })
      .refine(
        (v) => (v.previous_name === undefined) === (v.id === undefined),
        "编辑权限组时须同时提交 ID 和原组名",
      ),
  );
  const d = db(c.env);
  if (v.id === undefined) {
    await d.batch([
      d.statement("INSERT INTO v2_server_group(name) VALUES(?)", [v.name]),
      audit(c.env, c.get("user").id, "group.save", v.name),
    ]);
  } else {
    const [update] = await d.batch([
      d.statement(
        "UPDATE v2_server_group SET name=? WHERE id=? AND name=? RETURNING id",
        [v.name, v.id, v.previous_name!],
      ),
      d.statement(
        "INSERT INTO audit_log(actor_id,action,target) SELECT ?,'group.save',? WHERE changes()>0",
        [c.get("user").id, String(v.id)],
      ),
    ]);
    if (!update?.results.length)
      throw new ApiError(
        409,
        "权限组已被修改或删除，请刷新后重试",
        "group_conflict",
      );
  }
  return c.json({ data: true });
});
adminRoutes.get("/server/manage/getNodes", async (c) => {
  const input = z
    .object({
      search: z.string().max(100).default(""),
      type: z.string().max(32).default(""),
      machine: z
        .string()
        .regex(/^(?:|standalone|[1-9]\d*)$/)
        .default(""),
      group: z
        .string()
        .regex(/^(?:|[1-9]\d*)$/)
        .default(""),
      sort: z.enum(["sort", "id", "online"]).default("sort"),
      direction: z.enum(["asc", "desc"]).default("asc"),
    })
    .parse(c.req.query());
  const order = input.sort === "online" ? "online" : `s.${input.sort}`;
  const rows = await db(c.env).all<
    ServerRow & { last_seen_at: number | null; status_json: string | null }
  >(
    `SELECT s.*,n.last_seen_at,n.status_json,(SELECT COUNT(DISTINCT o.user_id) FROM online_device o JOIN v2_user u ON u.id=o.user_id JOIN server_group_members g ON g.server_id=o.node_id AND g.group_id=u.group_id WHERE o.node_id=COALESCE(s.parent_id,s.id) AND s.enabled=1 AND EXISTS(SELECT 1 FROM v2_server source WHERE source.id=o.node_id AND source.enabled=1 AND source.deleted_at IS NULL) AND o.seen_at>unixepoch()-180 AND o.seen_at<=unixepoch() AND u.banned=0 AND u.plan_id IS NOT NULL AND (u.expired_at IS NULL OR u.expired_at>unixepoch()) AND u.u<u.transfer_enable-u.d) AS online,COALESCE(t.u,0) AS u,COALESCE(t.d,0) AS d,COALESCE(t.revision,1) AS traffic_revision,t.reset_at AS traffic_reset_at FROM v2_server s LEFT JOIN node_status n ON n.node_id=COALESCE(s.parent_id,s.id) LEFT JOIN node_traffic t ON t.node_id=COALESCE(s.parent_id,s.id) WHERE s.deleted_at IS NULL
      AND (instr(lower(s.name),lower(?))>0 OR instr(lower(s.host),lower(?))>0)
      AND (?='' OR s.type=?) AND (?='' OR (?='standalone' AND s.machine_id IS NULL) OR s.machine_id=?)
      AND (?='' OR EXISTS(SELECT 1 FROM server_group_members g WHERE g.server_id=s.id AND g.group_id=?))
      ORDER BY ${order} ${input.direction},s.id LIMIT ? OFFSET ?`,
    [
      input.search,
      input.search,
      input.type,
      input.type,
      input.machine,
      input.machine,
      input.machine && input.machine !== "standalone"
        ? Number(input.machine)
        : null,
      input.group,
      input.group ? Number(input.group) : null,
      c.req.query("all") === "1" ? 2001 : 50,
      c.req.query("all") === "1" ? 0 : page(c),
    ],
  );
  if (rows.length > 2000)
    throw new ApiError(413, "节点数量超过目录上限，请使用分页查询");
  return c.json({
    data: rows.map(({ token_hash, ...r }) => ({
      ...r,
      has_token: !!token_hash,
      group_ids: JSON.parse(r.group_ids) as number[],
      route_ids: JSON.parse(r.route_ids) as number[],
      rate_time_ranges: JSON.parse(r.rate_time_ranges) as unknown[],
      tags: JSON.parse(r.tags) as string[],
      protocol_settings: readProtocolSettings(r.protocol_settings),
    })),
  });
});
adminRoutes.post("/server/manage/save", async (c) => {
  const v = await body(c, serverInput);
  await saveNode(c.env, c.get("user").id, v);
  return c.json({ data: true });
});
adminRoutes.post("/server/manage/generateKey", async (c) => {
  const value = await body(
    c,
    z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("reality") }),
      z.strictObject({ kind: z.literal("ss2022"), cipher: ss2022Cipher }),
      z.strictObject({ kind: z.literal("ech"), public_name: tlsDnsName }),
      z
        .strictObject({
          kind: z.literal("vless"),
          appearance: z.enum(["native", "xorpub", "random"]).default("native"),
          rtt: z.enum(["0rtt", "1rtt"]).default("0rtt"),
          ticket_seconds: z.number().int().min(0).max(86400).default(600),
          key_count: z.number().int().min(1).max(VLESS_MAX_KEYS).optional(),
          key_types: z
            .array(z.enum(vlessKeyTypes))
            .min(1)
            .max(VLESS_MAX_KEYS)
            .optional(),
        })
        .refine(
          (v) => !(v.key_count !== undefined && v.key_types !== undefined),
          "请选择 key_count 或按顺序提供 key_types",
        ),
    ]),
  );
  // Candidate keys are returned only to this administrator; generation does not mutate a node.
  const data =
    value.kind === "ech"
      ? echKeys(value.public_name)
      : value.kind === "vless"
        ? await vlessKeys(
            `mlkem768x25519plus.${value.appearance}.${value.rtt}`,
            `mlkem768x25519plus.${value.appearance}.${value.ticket_seconds}s`,
            value.key_types ??
              Array.from(
                { length: value.key_count ?? 1 },
                () => "x25519" as const,
              ),
          )
        : value.kind === "reality"
          ? await realityKeys()
          : {
              server_key: encodeBase64(
                crypto.getRandomValues(
                  new Uint8Array(
                    value.cipher === "2022-blake3-aes-128-gcm" ? 16 : 32,
                  ),
                ),
              ),
            };
  return c.json({ data });
});
adminRoutes.post("/server/manage/generateEchKey", async (c) => {
  const value = await body(c, z.strictObject({ public_name: tlsDnsName }));
  return c.json({ data: echKeys(value.public_name) });
});
adminRoutes.post("/server/manage/rotateToken", async (c) => {
  const v = await body(c, z.object({ id })),
    token = randomToken(),
    d = db(c.env);
  if (
    !(await d.first(
      "SELECT id FROM v2_server WHERE id=? AND deleted_at IS NULL AND parent_id IS NULL",
      [v.id],
    ))
  )
    throw new ApiError(404, "节点不存在");
  await d.batch([
    d.statement(
      "UPDATE v2_server SET token_hash=?,revision=revision+1 WHERE id=? AND deleted_at IS NULL AND parent_id IS NULL",
      [await digest(token), v.id],
    ),
    audit(c.env, c.get("user").id, "server.rotate_token", String(v.id)),
  ]);
  return c.json({ data: { token } });
});
adminRoutes.get("/stat/traffic", async (c) =>
  c.json({
    data: await db(c.env).all(
      "SELECT day,SUM(u) AS u,SUM(d) AS d FROM user_traffic_daily GROUP BY day ORDER BY day DESC LIMIT 30",
    ),
  }),
);
adminRoutes.get("/config/fetch", async (c) => {
  const { revision: _, ...registration } = await registrationPolicy(c.env);
  const value = await settings(c.env);
  return c.json({
    data: {
      site_name: value.site_name ?? "Xboard Edge",
      ...siteBrandingInput.parse(value),
      site: siteSettingsInput.parse(value.site ?? {}),
      reset_traffic_method: value.reset_traffic_method ?? "first_day_month",
      ...registration,
      ...intervalSettings(value),
      show_info_to_server_enable: value.show_info_to_server_enable === true,
      show_protocol_to_server_enable:
        value.show_protocol_to_server_enable === true,
    },
  });
});
adminRoutes.post("/config/save", async (c) => {
  const patch = await body(
    c,
    z
      .strictObject({
        site_name: z.string().trim().min(1).max(100).optional(),
        ...siteBrandingFields,
        site: siteSettingsInput.optional(),
        registration_open: z.boolean().optional(),
        reset_traffic_method: resetPolicy.optional(),
        server_push_interval: serverPushInterval.optional(),
        server_pull_interval: serverPullInterval.optional(),
        show_info_to_server_enable: z.boolean().optional(),
        show_protocol_to_server_enable: z.boolean().optional(),
        ...registrationConfigFields,
      })
      .refine((value) => Object.keys(value).length > 0, "请提供需要保存的设置"),
  );
  if (
    patch.email_whitelist_enable !== undefined ||
    patch.email_whitelist_suffix !== undefined
  ) {
    if (
      patch.email_whitelist_enable === undefined ||
      !patch.email_whitelist_suffix
    )
      throw new ApiError(422, "请同时提供邮箱白名单开关和域名");
    if (patch.email_whitelist_enable && !patch.email_whitelist_suffix.length)
      throw new ApiError(422, "启用邮箱白名单时至少填写一个完整域名");
  }
  const d = db(c.env);
  await d.batch([
    ...Object.entries(patch).map(([key, value]) =>
      d.statement(
        "INSERT INTO v2_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=unixepoch() WHERE v2_settings.value<>excluded.value",
        [key, JSON.stringify(value)],
      ),
    ),
    audit(c.env, c.get("user").id, "settings.save", "system", {
      fields: Object.keys(patch),
    }),
  ]);
  return c.json({ data: true });
});
adminRoutes.route("/", noticeAdminRoutes);
adminRoutes.get("/audit/fetch", async (c) =>
  c.json({
    data: await db(c.env).all(
      "SELECT * FROM audit_log ORDER BY id DESC LIMIT 50 OFFSET ?",
      [page(c)],
    ),
  }),
);
