import { Hono } from "hono";
import { z } from "zod";
import {
  id,
  nodeRouteInput,
  nodeBatchInput,
  operationTarget,
  revisionTarget,
  nodeTrafficResetInput,
  nodeTrafficBatchResetInput,
  nodeTrafficTarget,
  parseVlessConfig,
  serverInput,
  serverGroupName,
} from "@xboard/contracts";
import { type Database, type ServerRow, type SqlValue } from "@xboard/database";
import type { AppEnv, Env } from "../env";
import { readProtocolSettings } from "../lib/node-protocol";
import { normalizeAdvancedTls } from "../lib/advanced-tls";
import { ApiError, body, db, digest, page, randomToken } from "../lib";
import {
  encodeBase64,
  realityKeys,
  validateRealityPair,
  vlessKeys,
} from "../lib/node-keys";

interface Mutation {
  d: Database;
  gate: string;
  values: SqlValue[];
  assert: (condition: string, values?: SqlValue[]) => D1PreparedStatement;
  result: (expression: string, values?: SqlValue[]) => D1PreparedStatement;
}
function operationError(error: unknown): never {
  if (error instanceof ApiError) throw error;
  const message = String(error);
  if (
    message.includes("UNIQUE constraint failed: v2_server.code, v2_server.type")
  )
    throw new ApiError(
      409,
      "该协议下的自定义节点ID已被使用",
      "node_code_conflict",
    );
  if (message.includes("node_operation_id_conflict"))
    throw new ApiError(
      409,
      "请求编号已用于不同内容，请刷新后重试",
      "request_id_conflict",
    );
  if (/verified=1|node_has_children|invalid_node_parent/.test(message))
    throw new ApiError(
      409,
      "配置版本或父子关系已变化，请刷新后核对再操作",
      "node_conflict",
    );
  if (message.includes("node_child_limit"))
    throw new ApiError(409, "每个独立节点最多关联 100 条线路别名");
  if (message.includes("invalid_alias_config"))
    throw new ApiError(409, "父节点配置已变化，请刷新后重新选择父节点");
  if (message.includes("invalid_node_route"))
    throw new ApiError(409, "绑定的路由已删除或不存在，请刷新后重新选择");
  if (/FOREIGN KEY constraint|node_route_in_use/.test(message))
    throw new ApiError(
      409,
      "仍有用户、节点、续费码或历史记录引用此项，无法删除",
      "resource_in_use",
    );
  throw error;
}

// Imported IDs may already reach the API limit. Allocate a free ID atomically.
const autoNodeId = `CASE
  WHEN NOT EXISTS(SELECT 1 FROM v2_server WHERE id>=2147483647) THEN NULL
  WHEN NOT EXISTS(SELECT 1 FROM v2_server WHERE id=1) THEN 1
  ELSE COALESCE((SELECT n.id+1 FROM v2_server n WHERE n.id BETWEEN 1 AND 2147483646
    AND NOT EXISTS(SELECT 1 FROM v2_server used WHERE used.id=n.id+1)
    ORDER BY n.id LIMIT 1),2147483647) END`;
/** Claim, compare versions, apply and audit in one D1 transaction. Replay never applies twice. */
async function mutate<T>(
  env: Env,
  actor: number,
  requestId: string,
  action: string,
  payload: unknown,
  build: (m: Mutation) => Promise<D1PreparedStatement[]>,
): Promise<T> {
  const d = db(env),
    hash = await digest(JSON.stringify(payload)),
    owner = crypto.randomUUID();
  const previous = await d.first<{
    actor_id: number;
    action: string;
    payload_hash: string;
    result_json: string;
  }>(
    "SELECT actor_id,action,payload_hash,result_json FROM node_admin_operation WHERE request_id=?",
    [requestId],
  );
  if (previous) {
    if (
      previous.actor_id !== actor ||
      previous.action !== action ||
      previous.payload_hash !== hash
    )
      throw new ApiError(409, "请求编号已用于不同内容", "request_id_conflict");
    return JSON.parse(previous.result_json) as T;
  }
  const gate =
      "EXISTS(SELECT 1 FROM node_admin_operation WHERE request_id=? AND owner=?)",
    values: SqlValue[] = [requestId, owner];
  const m: Mutation = {
    d,
    gate,
    values,
    assert: (condition, bindings = []) =>
      d.statement(
        `UPDATE node_admin_operation SET verified=CASE WHEN (${condition}) THEN 1 ELSE 0 END WHERE request_id=? AND owner=?`,
        [...bindings, ...values],
      ),
    result: (expression, bindings = []) =>
      d.statement(
        `UPDATE node_admin_operation SET result_json=${expression} WHERE request_id=? AND owner=?`,
        [...bindings, ...values],
      ),
  };
  try {
    const statements = await build(m);
    await d.batch([
      d.statement(
        "INSERT INTO node_admin_operation(request_id,actor_id,action,payload_hash,owner) VALUES(?,?,?,?,?) ON CONFLICT(request_id) DO NOTHING",
        [requestId, actor, action, hash, owner],
      ),
      ...statements,
      d.statement(
        `INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,?,?,json_object('request_id',?) WHERE ${gate}`,
        [actor, action, requestId, requestId, ...values],
      ),
    ]);
    const record = await d.first<{ result_json: string }>(
      "SELECT result_json FROM node_admin_operation WHERE request_id=?",
      [requestId],
    );
    return JSON.parse(record!.result_json) as T;
  } catch (error) {
    return operationError(error);
  }
}

export async function saveNode(
  env: Env,
  actor: number,
  v: z.infer<typeof serverInput>,
) {
  return mutate<{ id: number }>(
    env,
    actor,
    v.request_id ?? crypto.randomUUID(),
    "server.save",
    v,
    async (m) => {
      const old = v.id
        ? await m.d.first<ServerRow>("SELECT * FROM v2_server WHERE id=?", [
            v.id,
          ])
        : null;
      if (v.id !== undefined && (!old || old.deleted_at !== null))
        throw new ApiError(404, "节点不存在");
      const parentId =
        v.parent_id === undefined ? (old?.parent_id ?? null) : v.parent_id;
      const parent = parentId
        ? await m.d.first<ServerRow>(
            "SELECT * FROM v2_server WHERE id=? AND parent_id IS NULL AND deleted_at IS NULL",
            [parentId],
          )
        : null;
      if (parentId && (!parent || parent.id === v.id))
        throw new ApiError(422, "父节点必须是不同的独立节点");
      // Established physical identities cannot silently become aliases (or vice versa).
      if (
        old &&
        old.parent_id !== parentId &&
        (await m.d.first(
          "SELECT 1 FROM traffic_batch WHERE node_id=? UNION ALL SELECT 1 FROM node_report_batch WHERE node_id=? UNION ALL SELECT 1 FROM node_traffic WHERE node_id=? LIMIT 1",
          [old.id, old.id, old.id],
        ))
      )
        throw new ApiError(
          409,
          "已有上报历史的节点不能切换父节点关系，请新建线路别名",
        );
      const machineId = parent
        ? null
        : v.machine_id === undefined
          ? (old?.machine_id ?? null)
          : v.machine_id;
      if (
        machineId !== null &&
        !(await m.d.first("SELECT id FROM v2_server_machine WHERE id=?", [
          machineId,
        ]))
      )
        throw new ApiError(422, "机器不存在");
      let settings =
        parent?.protocol_settings ?? JSON.stringify(v.protocol_settings);
      const p = normalizeAdvancedTls(readProtocolSettings(settings));
      if (!parent) settings = JSON.stringify(p);
      await validateRealityPair(
        p.reality_private_key,
        p.tls.reality_public_key,
      );
      const routes =
        parent?.route_ids ??
        (v.route_ids === undefined
          ? (old?.route_ids ?? "[]")
          : JSON.stringify(v.route_ids));
      const fields: SqlValue[] = [
        v.code === undefined ? (old?.code ?? null) : v.code || null,
        v.name,
        parent?.type ?? v.type,
        v.host,
        v.port,
        parent?.server_port ?? v.server_port,
        parent?.group_ids ?? JSON.stringify(v.group_ids),
        JSON.stringify(v.tags),
        settings,
        parent?.rate_bps ?? v.rate_bps,
        parent?.transfer_enable ??
          (v.transfer_enable === undefined
            ? (old?.transfer_enable ?? 0)
            : (v.transfer_enable ?? 0)),
        +v.show,
        +v.enabled,
        v.sort,
        machineId,
        parentId,
        routes,
        parent?.rate_time_enable ??
          +(v.rate_time_enable ?? !!old?.rate_time_enable),
        parent?.rate_time_ranges ??
          (v.rate_time_ranges === undefined
            ? (old?.rate_time_ranges ?? "[]")
            : JSON.stringify(v.rate_time_ranges)),
      ];
      const checks: D1PreparedStatement[] = [];
      if (old)
        checks.push(
          m.assert(
            "EXISTS(SELECT 1 FROM v2_server WHERE id=? AND revision=? AND deleted_at IS NULL)",
            [old.id, v.revision!],
          ),
        );
      if (parent)
        checks.push(
          m.assert(
            "EXISTS(SELECT 1 FROM v2_server WHERE id=? AND revision=? AND parent_id IS NULL AND deleted_at IS NULL)",
            [parent.id, v.parent_revision ?? parent.revision],
          ),
        );
      if (machineId !== null)
        checks.push(
          m.assert("EXISTS(SELECT 1 FROM v2_server_machine WHERE id=?)", [
            machineId,
          ]),
        );
      if (old && parentId !== old.parent_id)
        checks.push(
          m.assert(
            "NOT EXISTS(SELECT 1 FROM traffic_batch WHERE node_id=?) AND NOT EXISTS(SELECT 1 FROM node_report_batch WHERE node_id=?) AND NOT EXISTS(SELECT 1 FROM node_traffic WHERE node_id=?)",
            [old.id, old.id, old.id],
          ),
        );
      const columns =
        "code,name,type,host,port,server_port,group_ids,tags,protocol_settings,rate_bps,transfer_enable,show,enabled,sort,machine_id,parent_id,route_ids,rate_time_enable,rate_time_ranges";
      const write = old
        ? m.d.statement(
            `UPDATE v2_server SET ${columns
              .split(",")
              .map((key) => key + "=?")
              .join(
                ",",
              )},revision=revision+1,updated_at=unixepoch() WHERE id=? AND ${m.gate}`,
            [...fields, old.id, ...m.values],
          )
        : m.d.statement(
            `INSERT INTO v2_server(id,${columns}) SELECT ${autoNodeId},${fields.map(() => "?").join(",")} WHERE ${m.gate}`,
            [...fields, ...m.values],
          );
      return [
        ...checks,
        write,
        m.result(
          old ? "json_object('id',?)" : "json_object('id',last_insert_rowid())",
          old ? [old.id] : [],
        ),
      ];
    },
  );
}

export const nodeAdminRoutes = new Hono<AppEnv>();
nodeAdminRoutes.get("/server/route/fetch", async (c) => {
  const all = c.req.query("all") === "1";
  const search = z
    .string()
    .trim()
    .max(100)
    .parse(c.req.query("search") ?? "");
  const rows = await db(c.env).all<{ match: string }>(
    `SELECT r.*,(SELECT COUNT(*) FROM server_route_binding b JOIN v2_server s ON s.id=b.server_id WHERE b.route_id=r.id AND s.deleted_at IS NULL AND s.parent_id IS NULL) AS nodes_count FROM v2_server_route r WHERE r.deleted_at IS NULL ${search ? "AND instr(lower(r.remarks),lower(?))>0" : ""} ORDER BY r.id LIMIT ? OFFSET ?`,
    [...(search ? [search] : []), all ? 2001 : 50, all ? 0 : page(c)],
  );
  if (rows.length > 2000)
    throw new ApiError(413, "路由超过目录上限，请使用分页");
  return c.json({
    data: rows.map((r) => ({ ...r, match: JSON.parse(r.match) as string[] })),
  });
});
nodeAdminRoutes.post("/server/route/save", async (c) => {
  const v = await body(c, nodeRouteInput);
  const result = await mutate(
    c.env,
    c.get("user").id,
    v.request_id,
    "server.route.save",
    v,
    async (m) => {
      const values: SqlValue[] = [
        v.remarks,
        JSON.stringify(v.match),
        v.action,
        v.action_value,
      ];
      return v.id
        ? [
            m.assert(
              "EXISTS(SELECT 1 FROM v2_server_route WHERE id=? AND revision=? AND deleted_at IS NULL)",
              [v.id, v.revision!],
            ),
            m.d.statement(
              `UPDATE v2_server_route SET remarks=?,match=?,action=?,action_value=?,revision=revision+1,updated_at=unixepoch() WHERE id=? AND ${m.gate}`,
              [...values, v.id, ...m.values],
            ),
            m.result("json_object('id',?)", [v.id]),
          ]
        : [
            m.d.statement(
              `INSERT INTO v2_server_route(remarks,match,action,action_value) SELECT ?,?,?,? WHERE ${m.gate}`,
              [...values, ...m.values],
            ),
            m.result("json_object('id',(SELECT MAX(id) FROM v2_server_route))"),
          ];
    },
  );
  return c.json({ data: result });
});
nodeAdminRoutes.post("/server/route/drop", async (c) => {
  const v = await body(c, operationTarget);
  const result = await mutate(
    c.env,
    c.get("user").id,
    v.request_id,
    "server.route.drop",
    v,
    async (m) => [
      m.assert(
        "EXISTS(SELECT 1 FROM v2_server_route WHERE id=? AND revision=? AND deleted_at IS NULL)",
        [v.id, v.revision],
      ),
      m.d.statement(
        `UPDATE v2_server_route SET deleted_at=unixepoch(),revision=revision+1 WHERE id=? AND ${m.gate}`,
        [v.id, ...m.values],
      ),
    ],
  );
  return c.json({ data: result });
});
nodeAdminRoutes.post("/server/manage/batchUpdate", async (c) => {
  const v = await body(c, nodeBatchInput);
  const result = await mutate(
    c.env,
    c.get("user").id,
    v.request_id,
    "server.batch_update",
    v,
    async (m) => [
      m.assert(
        "NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN v2_server s ON s.id=json_extract(j.value,'$.id') AND s.revision=json_extract(j.value,'$.revision') AND s.deleted_at IS NULL WHERE s.id IS NULL)",
        [JSON.stringify(v.nodes)],
      ),
      m.d.statement(
        `UPDATE v2_server SET enabled=COALESCE(?,enabled),show=COALESCE(?,show),sort=COALESCE((SELECT json_extract(j.value,'$.sort') FROM json_each(?) j WHERE json_extract(j.value,'$.id')=v2_server.id),sort),revision=revision+1,updated_at=unixepoch() WHERE id IN(SELECT json_extract(value,'$.id') FROM json_each(?)) AND ${m.gate}`,
        [
          v.enabled === undefined ? null : +v.enabled,
          v.show === undefined ? null : +v.show,
          JSON.stringify(v.nodes),
          JSON.stringify(v.nodes),
          ...m.values,
        ],
      ),
    ],
  );
  return c.json({ data: result });
});
async function resetNodeTraffic(
  env: Env,
  actor: number,
  requestId: string,
  nodes: z.infer<typeof nodeTrafficTarget>[],
) {
  const targets = [...nodes].sort((a, b) => a.id - b.id);
  return mutate(
    env,
    actor,
    requestId,
    "server.reset_traffic",
    targets,
    async (m) => {
      const encoded = JSON.stringify(targets);
      return [
        m.assert(
          `NOT EXISTS(SELECT 1 FROM json_each(?) j
        LEFT JOIN v2_server s ON s.id=json_extract(j.value,'$.id')
          AND s.revision=json_extract(j.value,'$.revision') AND s.deleted_at IS NULL AND s.parent_id IS NULL
        LEFT JOIN node_traffic t ON t.node_id=s.id
        WHERE s.id IS NULL OR COALESCE(t.revision,1)<>json_extract(j.value,'$.traffic_revision'))`,
          [encoded],
        ),
        // Capture the committed reset boundary. Retrying after new traffic arrives
        // returns this result without clearing any subsequently reported bytes.
        m.result(
          `(SELECT json_object('nodes',json_group_array(json_object(
          'id',s.id,'previous_u',COALESCE(t.u,0),'previous_d',COALESCE(t.d,0),
          'traffic_revision',COALESCE(t.revision,1)+1,'reset_at',unixepoch())))
        FROM json_each(?) j JOIN v2_server s ON s.id=json_extract(j.value,'$.id')
        LEFT JOIN node_traffic t ON t.node_id=s.id)`,
          [encoded],
        ),
        m.d.statement(
          `INSERT INTO node_traffic(node_id,u,d,revision,reset_at)
        SELECT json_extract(value,'$.id'),0,0,2,unixepoch() FROM json_each(?) WHERE ${m.gate}
        ON CONFLICT(node_id) DO UPDATE SET u=0,d=0,revision=node_traffic.revision+1,reset_at=excluded.reset_at`,
          [encoded, ...m.values],
        ),
      ];
    },
  );
}
nodeAdminRoutes.post("/server/manage/resetTraffic", async (c) => {
  const { request_id, ...node } = await body(c, nodeTrafficResetInput);
  return c.json({
    data: await resetNodeTraffic(c.env, c.get("user").id, request_id, [node]),
  });
});
nodeAdminRoutes.post("/server/manage/batchResetTraffic", async (c) => {
  const value = await body(c, nodeTrafficBatchResetInput);
  return c.json({
    data: await resetNodeTraffic(
      c.env,
      c.get("user").id,
      value.request_id,
      value.nodes,
    ),
  });
});
async function archiveNodes(
  env: Env,
  actor: number,
  requestId: string,
  nodes: z.infer<typeof revisionTarget>[],
) {
  return mutate(env, actor, requestId, "server.archive", nodes, async (m) => {
    const encoded = JSON.stringify(nodes);
    // One bounded JSON input reduces SQL parsing/execution versus 2*N statements.
    // D1 counts the entire batch as one Worker query/subrequest.
    // Children go first, but every change rolls back if any target is stale/in-use.
    return [
      m.assert(
        "NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN v2_server s ON s.id=json_extract(j.value,'$.id') AND s.revision=json_extract(j.value,'$.revision') AND s.deleted_at IS NULL WHERE s.id IS NULL)",
        [encoded],
      ),
      ...["IS NOT NULL", "IS NULL"].map((predicate) =>
        m.d.statement(
          `UPDATE v2_server SET deleted_at=unixepoch(),enabled=0,show=0,token_hash=NULL,machine_id=NULL,revision=revision+1,updated_at=unixepoch() WHERE parent_id ${predicate} AND id IN(SELECT json_extract(value,'$.id') FROM json_each(?)) AND ${m.gate}`,
          [encoded, ...m.values],
        ),
      ),
    ];
  });
}
nodeAdminRoutes.post("/server/manage/drop", async (c) => {
  const v = await body(c, operationTarget);
  return c.json({
    data: await archiveNodes(c.env, c.get("user").id, v.request_id, [
      { id: v.id, revision: v.revision },
    ]),
  });
});
nodeAdminRoutes.post("/server/manage/batchDelete", async (c) => {
  const v = await body(
    c,
    z
      .object({
        request_id: z.uuid(),
        nodes: z
          .array(revisionTarget)
          .min(1)
          .max(100)
          .refine((n) => new Set(n.map((v) => v.id)).size === n.length),
      })
      .strict(),
  );
  return c.json({
    data: await archiveNodes(c.env, c.get("user").id, v.request_id, v.nodes),
  });
});
nodeAdminRoutes.post("/server/manage/copy", async (c) => {
  const v = await body(
    c,
    operationTarget.extend({
      name: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .refine((s) => !/\p{Cc}/u.test(s)),
    }),
  );
  const result = await mutate(
    c.env,
    c.get("user").id,
    v.request_id,
    "server.copy",
    v,
    async (m) => {
      const node = await m.d.first<ServerRow>(
        "SELECT * FROM v2_server WHERE id=? AND deleted_at IS NULL",
        [v.id],
      );
      if (!node) throw new ApiError(404, "节点不存在");
      const settings = readProtocolSettings(node.protocol_settings);
      if (settings.tls.reality_public_key) {
        const keys = await realityKeys();
        settings.reality_private_key = keys.private_key;
        settings.tls.reality_public_key = keys.public_key;
        settings.tls.reality_short_id = keys.short_id;
      }
      if (node.type === "shadowsocks" && settings.cipher.startsWith("2022-"))
        settings.ss2022.server_key = encodeBase64(
          crypto.getRandomValues(
            new Uint8Array(
              settings.cipher === "2022-blake3-aes-128-gcm" ? 16 : 32,
            ),
          ),
        );
      if (node.type === "hysteria2" && settings.hysteria2.obfs.enabled)
        settings.hysteria2.obfs.password = randomToken();
      if (settings.encryption.enabled) {
        const client = parseVlessConfig(
          settings.encryption.encryption,
          "client",
        );
        const server = parseVlessConfig(
          settings.encryption.decryption,
          "server",
        );
        if (
          !client ||
          !server ||
          client.keyTypes.length !== server.keyTypes.length ||
          client.keyTypes.some((type, index) => type !== server.keyTypes[index])
        )
          throw new ApiError(422, "请检查原节点的 VLESS 加密与解密配置");
        settings.encryption = {
          enabled: true,
          ...(await vlessKeys(client.prefix, server.prefix, client.keyTypes)),
        };
      }
      // ECH belongs to the TLS endpoint/DNS configuration; a disabled copy keeps
      // that association until the administrator chooses a different endpoint.
      return [
        m.assert(
          "EXISTS(SELECT 1 FROM v2_server WHERE id=? AND revision=? AND deleted_at IS NULL)",
          [v.id, v.revision],
        ),
        m.d.statement(
          `INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids,tags,protocol_settings,rate_bps,transfer_enable,show,enabled,sort,token_hash,route_ids,rate_time_enable,rate_time_ranges)
        SELECT ${autoNodeId},?,type,host,port,server_port,group_ids,tags,?,rate_bps,transfer_enable,0,0,sort,?,route_ids,rate_time_enable,rate_time_ranges FROM v2_server WHERE id=? AND ${m.gate}`,
          [
            v.name,
            JSON.stringify(settings),
            await digest(randomToken()),
            v.id,
            ...m.values,
          ],
        ),
        m.result(
          "json_object('id',last_insert_rowid(),'enabled',json('false'))",
        ),
      ];
    },
  );
  return c.json({ data: result });
});
for (const [route, table] of [
  ["/plan/drop", "v2_plan"],
  ["/server/group/drop", "v2_server_group"],
] as const) {
  nodeAdminRoutes.post(route, async (c) => {
    const v = await body(
      c,
      z
        .object({
          id,
          request_id: z.uuid(),
          name:
            table === "v2_server_group"
              ? serverGroupName
              : z.string().min(1).max(100),
        })
        .strict(),
    );
    const result = await mutate(
      c.env,
      c.get("user").id,
      v.request_id,
      table + ".drop",
      v,
      async (m) => [
        m.assert(`EXISTS(SELECT 1 FROM ${table} WHERE id=? AND name=?)`, [
          v.id,
          v.name,
        ]),
        m.d.statement(`DELETE FROM ${table} WHERE id=? AND ${m.gate}`, [
          v.id,
          ...m.values,
        ]),
      ],
    );
    return c.json({ data: result });
  });
}
