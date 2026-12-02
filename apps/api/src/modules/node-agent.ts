import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  onlinePayload,
  safeInt,
  serverCode,
  sip003Options,
  id,
} from "@xboard/contracts";
import type { AppEnv, Env, NodeContext } from "../env";
import { machineGuard } from "./machines";
import { readProtocolSettings } from "../lib/node-protocol";
import { nodeIntervals } from "../lib/node-intervals";
import { prepareTraffic } from "../lib/node-traffic";
import { authorizedNodeUsers } from "../lib/node-users";
import {
  ApiError,
  body,
  constantEqual,
  db,
  digest,
  matchesEtag,
  now,
} from "../lib";

export const nodeRoutes = new Hono<AppEnv>();
export type AuthenticatedNode = NodeContext & { last_seen_at: number | null };
export async function authenticateNode(
  env: Env,
  identifier: unknown,
  token: string,
  protocol?: string,
): Promise<AuthenticatedNode> {
  if (
    token.length < 16 ||
    token.length > 256 ||
    (typeof identifier !== "string" && !id.safeParse(identifier).success)
  )
    throw new ApiError(403, "节点鉴权失败");
  const code = serverCode.safeParse(String(identifier));
  if (!code.success || !code.data) throw new ApiError(403, "节点鉴权失败");
  const numericId = /^\d+$/.test(code.data) ? Number(code.data) : 0;
  // Scope each lookup to live rows so SQLite can use the partial code index.
  const node = await db(env).first<AuthenticatedNode>(
    `SELECT s.*,n.last_seen_at FROM v2_server s LEFT JOIN node_status n ON n.node_id=s.id
      WHERE (s.code=? AND s.deleted_at IS NULL) OR (s.id=? AND s.deleted_at IS NULL)
      ORDER BY s.type=? DESC, s.code=? DESC, s.id LIMIT 1`,
    [
      code.data,
      numericId > 0 && numericId <= 2147483647 ? numericId : null,
      protocol ?? "",
      code.data,
    ],
  );
  if (!node || !node.enabled || node.parent_id !== null)
    throw new ApiError(403, "节点鉴权失败");
  const supplied = await digest(token),
    expected = node.token_hash ?? (await digest(env.NODE_TOKEN ?? ""));
  if (
    !constantEqual(supplied, expected) ||
    (!node.token_hash && !env.NODE_TOKEN)
  )
    throw new ApiError(403, "节点鉴权失败");
  if (protocol && node.type !== protocol)
    throw new ApiError(422, "节点协议不匹配");
  return node;
}
export async function touchNode(
  env: Env,
  node: AuthenticatedNode,
): Promise<void> {
  if ((node.last_seen_at ?? 0) > now() - 60) return;
  const auth = node.machine_auth
    ? machineGuard(node.machine_auth, node.id)
    : { sql: "1=1", values: [] };
  const gate = {
    sql: `(${auth.sql}) AND EXISTS(SELECT 1 FROM v2_server WHERE id=? AND revision=? AND parent_id IS NULL AND deleted_at IS NULL AND enabled=1)`,
    values: [...auth.values, node.id, node.revision],
  };
  await db(env).run(
    `INSERT INTO node_status(node_id,last_seen_at) SELECT ?,? WHERE ${gate.sql} ON CONFLICT(node_id)
    DO UPDATE SET last_seen_at=excluded.last_seen_at WHERE node_status.last_seen_at<=excluded.last_seen_at-60`,
    [node.id, now(), ...gate.values],
  );
}
nodeRoutes.use("*", async (c, next) => {
  if (c.req.query("machine_id") !== undefined)
    throw new ApiError(
      403,
      "机器模式请使用 V2 节点接口",
      "machine_auth_failed",
    );
  const type = c.req.query("node_type"),
    aliases: Record<string, string> = { v2ray: "vmess", hysteria: "hysteria2" };
  const node = await authenticateNode(
    c.env,
    c.req.query("node_id"),
    c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ??
      c.req.query("token") ??
      "",
    type && type !== "v2node" ? (aliases[type] ?? type) : undefined,
  );
  c.set("node", node);
  await next();
  if (
    c.res.status < 400 &&
    !["push", "alive", "status"].includes(c.req.path.split("/").at(-1) ?? "")
  )
    await touchNode(c.env, node);
});
async function jsonEtag(c: Context<AppEnv>, value: unknown) {
  const text = JSON.stringify(value),
    etag = '"' + (await digest(text)) + '"';
  c.header("ETag", etag);
  if (matchesEtag(c.req.header("if-none-match"), etag))
    return c.body(null, 304);
  return c.body(text, 200, { "Content-Type": "application/json" });
}
export async function nodeConfiguration(
  env: Env,
  n: NodeContext,
  intervals?: Awaited<ReturnType<typeof nodeIntervals>>,
) {
  const p = readProtocolSettings(n.protocol_settings);
  const routes = await db(env).all<{
    id: number;
    match: string;
    action: string;
    action_value: string | null;
  }>(
    "SELECT r.id,r.match,r.action,r.action_value FROM server_route_binding b JOIN v2_server_route r ON r.id=b.route_id WHERE b.server_id=? AND r.deleted_at IS NULL ORDER BY b.position",
    [n.id],
  );
  const reality = !!p.tls.reality_public_key;
  const config = {
    ...(p.node.kernel_type ? { kernel_type: p.node.kernel_type } : {}),
    custom_outbounds: p.node.custom_outbounds,
    custom_routes: p.node.custom_routes,
    cert_config: p.node.cert_config,
    protocol: n.type === "hysteria2" ? "hysteria" : n.type,
    listen_ip: "0.0.0.0",
    server_port: n.server_port,
    host: n.host,
    network: p.transport.kind,
    networkSettings:
      p.transport.kind === "ws"
        ? {
            // Xray reads early data from the path and consumes this query itself.
            path:
              p.transport.path +
              (p.transport.max_early_data > 0
                ? `${p.transport.path.includes("?") ? "&" : "?"}ed=${p.transport.max_early_data}`
                : ""),
            headers: { Host: p.transport.host },
          }
        : p.transport.kind === "grpc"
          ? { serviceName: p.transport.service_name }
          : p.transport.kind === "h2"
            ? { path: p.transport.path, host: p.transport.hosts }
            : p.transport.kind === "httpupgrade" || p.transport.kind === "xhttp"
              ? {
                  path: p.transport.path,
                  host: p.transport.host,
                  ...(p.transport.kind === "xhttp"
                    ? {
                        mode: p.transport.mode,
                        ...(Object.keys(p.transport.extra).length
                          ? { extra: p.transport.extra }
                          : {}),
                      }
                    : {}),
                }
              : null,
    tls: reality ? 2 : p.tls.enabled ? 1 : 0,
    tls_settings: reality
      ? {
          server_name: p.tls.server_name,
          server_port: p.reality_server_port,
          private_key: p.reality_private_key,
          public_key: p.tls.reality_public_key,
          short_id: p.tls.reality_short_id,
        }
      : {
          server_name: p.tls.server_name,
          allow_insecure: p.tls.insecure,
          ...(p.tls.alpn.length
            ? { alpn: p.tls.alpn }
            : n.type === "tuic"
              ? { alpn: ["h3"] }
              : {}),
          ...(p.tls.ech.enabled
            ? {
                ech: {
                  ...p.tls.ech,
                  ...(p.ech_private_key ? { key: p.ech_private_key } : {}),
                  ...(p.ech_key_path ? { key_path: p.ech_key_path } : {}),
                },
              }
            : {}),
        },
    server_name: p.tls.server_name,
    flow: p.flow,
    ...(["vmess", "vless", "trojan"].includes(n.type)
      ? {
          multiplex: {
            ...p.multiplex,
            // Stored rates are client upload/download. An inbound's send/receive
            // limits are the opposite direction; asymmetric rates must not collapse.
            brutal: {
              ...p.multiplex.brutal,
              up_mbps: p.multiplex.brutal.down_mbps,
              down_mbps: p.multiplex.brutal.up_mbps,
            },
          },
        }
      : {}),
    ...(n.type === "vless" && p.encryption.enabled
      ? { decryption: p.encryption.decryption }
      : {}),
    cipher: p.cipher,
    ...(n.type === "shadowsocks" && p.cipher.startsWith("2022-")
      ? { server_key: p.ss2022.server_key }
      : {}),
    plugin: p.sip003.enabled ? "v2ray-plugin" : null,
    plugin_opts: p.sip003.enabled ? sip003Options(p.sip003) : null,
    ...(n.type === "hysteria2"
      ? {
          version: 2,
          up_mbps: p.hysteria2.up_mbps,
          down_mbps: p.hysteria2.down_mbps,
          obfs: p.hysteria2.obfs.enabled ? "salamander" : null,
          "obfs-password": p.hysteria2.obfs.enabled
            ? p.hysteria2.obfs.password
            : null,
        }
      : {}),
    ...(n.type === "anytls" ? { padding_scheme: p.anytls.padding_scheme } : {}),
    ...(n.type === "tuic"
      ? {
          version: 5,
          congestion_control: p.tuic.congestion_control,
          // Xboard sends fixed TUIC server settings. Each client selects its
          // own heartbeat, resumption and UDP relay mode.
          auth_timeout: "3s",
          heartbeat: "3s",
          zero_rtt_handshake: false,
        }
      : {}),
    ...(routes.length
      ? {
          routes: routes.map((route) => ({
            ...route,
            match: JSON.parse(route.match) as string[],
          })),
        }
      : {}),
    base_config: intervals ?? (await nodeIntervals(env)),
  };
  return config;
}
export async function nodeConfig(c: Context<AppEnv>) {
  return jsonEtag(c, await nodeConfiguration(c.env, c.get("node")));
}
nodeRoutes.get("/config", nodeConfig);
export async function nodeUserList(env: Env, node: NodeContext) {
  return authorizedNodeUsers(env, node.id);
}
export async function nodeUsers(c: Context<AppEnv>) {
  return jsonEtag(c, { users: await nodeUserList(c.env, c.get("node")) });
}
nodeRoutes.get("/user", nodeUsers);
nodeRoutes.post("/push", async (c) => {
  const id = await ingestNodeUpdate(
    c.env,
    c.get("node"),
    { traffic: await body(c, z.unknown()) },
    c.req.raw.headers.get("x-report-id") ?? undefined,
  );
  c.header("X-Report-Id", id);
  return c.json({ data: true });
});
nodeRoutes.post("/alive", async (c) => {
  await ingestNodeUpdate(c.env, c.get("node"), {
    alive: await body(c, onlinePayload),
  });
  return c.json({ data: true });
});
export async function nodeAliveList(c: Context<AppEnv>) {
  const rows = await db(c.env).all<{ user_id: number; count: number }>(
    `SELECT o.user_id,COUNT(DISTINCT o.ip) AS count FROM online_device o
     JOIN v2_user u ON u.id=o.user_id
     JOIN server_group_members g ON g.group_id=u.group_id AND g.server_id=?
     JOIN server_group_members source ON source.server_id=o.node_id AND source.group_id=u.group_id
     JOIN v2_server s ON s.id=o.node_id AND s.enabled=1 AND s.deleted_at IS NULL AND s.parent_id IS NULL
     WHERE u.device_limit>0 AND o.seen_at>? AND u.banned=0
     AND u.plan_id IS NOT NULL
     AND (u.expired_at IS NULL OR u.expired_at>?) AND u.u<u.transfer_enable-u.d GROUP BY o.user_id`,
    [c.get("node").id, now() - 180, now()],
  );
  return c.json({
    alive: Object.fromEntries(rows.map((r) => [String(r.user_id), r.count])),
  });
}
nodeRoutes.get("/alivelist", nodeAliveList);
const memory = z.object({ total: safeInt, used: safeInt });
export const nodeStatusSchema = z.object({
  cpu: z.number().min(0).max(100),
  mem: memory,
  swap: memory,
  disk: memory,
});
nodeRoutes.post("/status", async (c) => {
  await ingestNodeUpdate(c.env, c.get("node"), {
    status: await body(c, nodeStatusSchema),
  });
  return c.json({ data: true, code: 0, message: "success" });
});

export interface NodeUpdate {
  traffic?: unknown;
  alive?: z.infer<typeof onlinePayload>;
  online?: Record<string, number>;
  status?: Record<string, unknown>;
  metrics?: Record<string, unknown>;
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => JSON.stringify(key) + ":" + canonical(item))
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}
export function validateReportId(provided?: string): string {
  if (provided !== undefined && !/^[a-zA-Z0-9_.:-]{1,100}$/.test(provided))
    throw new ApiError(422, "上报批次编号无效");
  // Legacy clients cannot distinguish retries from equal new deltas without an ID.
  return provided ?? crypto.randomUUID();
}
/** Shared atomic ingestion for V1 push/alive/status and V2 combined reports. */
export async function ingestNodeUpdate(
  env: Env,
  node: NodeContext,
  value: NodeUpdate,
  provided?: string,
  combined = false,
  fingerprint?: unknown,
): Promise<string> {
  const batch = validateReportId(provided),
    owner = crypto.randomUUID(),
    time = now(),
    d = db(env);
  const traffic =
    value.traffic === undefined
      ? undefined
      : prepareTraffic(value.traffic, node, time);
  const statements: D1PreparedStatement[] = [];
  const reportGate = combined
    ? "EXISTS(SELECT 1 FROM node_report_batch WHERE node_id=? AND report_id=? AND ingest_owner=?)"
    : "1=1";
  const auth = node.machine_auth
    ? machineGuard(node.machine_auth, node.id)
    : { sql: "1=1", values: [] };
  const live =
    "EXISTS(SELECT 1 FROM v2_server WHERE id=? AND revision=? AND enabled=1 AND deleted_at IS NULL AND parent_id IS NULL)";
  const gate = `(${reportGate}) AND (${auth.sql}) AND (${live})`;
  const gateValues = [
    ...(combined ? [node.id, batch, owner] : []),
    ...auth.values,
    node.id,
    node.revision,
  ];
  statements.push(
    d.statement(`SELECT ${live} AS authorized`, [node.id, node.revision]),
  );
  if (node.machine_auth)
    statements.push(
      d.statement(`SELECT ${auth.sql} AS authorized`, auth.values),
    );
  if (combined)
    statements.push(
      d.statement(
        `INSERT INTO node_report_batch(node_id,report_id,payload_hash,ingest_owner,created_at) SELECT ?,?,?,?,? WHERE ${auth.sql} AND ${live} ON CONFLICT(node_id,report_id) DO NOTHING`,
        [
          node.id,
          batch,
          await digest(canonical(fingerprint ?? value)),
          owner,
          time,
          ...auth.values,
          node.id,
          node.revision,
        ],
      ),
    );
  if (traffic !== undefined) {
    const hash = await digest(traffic.identity_json);
    // Zero deltas still belong to the batch identity, but need no accounting
    // event. Keep raw bytes in the predicate: a zero-rate node still has usage.
    statements.push(
      d.statement(
        `INSERT INTO traffic_batch(node_id,batch_id,payload_hash,created_at,ingest_owner) SELECT ?,?,?,?,? WHERE ${gate} ON CONFLICT(node_id,batch_id) DO NOTHING`,
        [node.id, batch, hash, time, owner, ...gateValues],
      ),
    );
    statements.push(
      d.statement(
        `INSERT INTO traffic_event(node_id,batch_id,user_id,raw_u,raw_d,billed_u,billed_d,created_at,rate_bps)
      SELECT ?,?,u.id,json_extract(j.value,'$[1]'),json_extract(j.value,'$[2]'),json_extract(j.value,'$[3]'),json_extract(j.value,'$[4]'),?,?
      FROM json_each(?) j CROSS JOIN v2_user u ON u.id=json_extract(j.value,'$[0]')
      CROSS JOIN server_group_members g ON g.server_id=? AND g.group_id=u.group_id
      WHERE (json_extract(j.value,'$[1]')>0 OR json_extract(j.value,'$[2]')>0)
      AND EXISTS(SELECT 1 FROM traffic_batch WHERE node_id=? AND batch_id=? AND payload_hash=? AND ingest_owner=?) AND ${gate}
      ON CONFLICT(node_id,batch_id,user_id) DO NOTHING`,
        [
          node.id,
          batch,
          time,
          traffic.rate_bps,
          traffic.rows_json,
          node.id,
          node.id,
          batch,
          hash,
          owner,
          ...gateValues,
        ],
      ),
    );
    // Count accepted raw traffic once per batch, independently of user billing
    // and node configuration revisions. Replays retain their original owner.
    if (traffic.has_nonzero)
      statements.push(
        d.statement(
          `INSERT INTO node_traffic(node_id,u,d)
          SELECT ?,SUM(raw_u),SUM(raw_d) FROM traffic_event
          WHERE node_id=? AND batch_id=?
          AND EXISTS(SELECT 1 FROM traffic_batch WHERE node_id=? AND batch_id=? AND ingest_owner=?)
          AND ${gate} HAVING COUNT(*)>0
          ON CONFLICT(node_id) DO UPDATE SET u=node_traffic.u+excluded.u,d=node_traffic.d+excluded.d`,
          [node.id, node.id, batch, node.id, batch, owner, ...gateValues],
        ),
      );
  }
  if (value.alive !== undefined) {
    const rows = Object.entries(value.alive).flatMap(([uid, ips]) =>
      [...new Set(ips)].map((ip) => [
        Number(uid),
        ip.includes(":")
          ? new URL("http://[" + ip + "]/").hostname.slice(1, -1)
          : ip,
      ]),
    );
    const snapshot = JSON.stringify(rows);
    // CROSS JOIN fixes the loop order: report rows -> user primary key -> group
    // membership. A normal JOIN can scan every group user once per report row.
    const eligible = `FROM json_each(?) j
      CROSS JOIN v2_user u ON u.id=json_extract(j.value,'$[0]')
      CROSS JOIN server_group_members g ON g.server_id=? AND g.group_id=u.group_id
      WHERE u.banned=0 AND u.plan_id IS NOT NULL
      AND (u.expired_at IS NULL OR u.expired_at>?) AND u.u<u.transfer_enable-u.d`;
    // Preserve retained rows and refresh seen_at below. A scalar JSON key makes
    // this an indexed set lookup. Tuple NOT IN can rescan the complete set for
    // every changed IP to handle SQL's three-valued NULL comparison semantics.
    statements.push(
      d.statement(
        `DELETE FROM online_device WHERE node_id=? AND ${gate}
        AND json_array(user_id,ip) NOT IN (SELECT json_array(u.id,json_extract(j.value,'$[1]')) ${eligible})`,
        [node.id, ...gateValues, snapshot, node.id, time],
      ),
    );
    statements.push(
      d.statement(
        `INSERT INTO online_device(node_id,user_id,ip,seen_at)
      SELECT ?,u.id,json_extract(j.value,'$[1]'),? ${eligible} AND ${gate}
      ON CONFLICT(node_id,user_id,ip) DO UPDATE SET seen_at=excluded.seen_at`,
        [node.id, time, snapshot, node.id, time, ...gateValues],
      ),
    );
  }
  if (value.online !== undefined) {
    const snapshot = JSON.stringify(value.online);
    const eligible = `FROM json_each(?) j
      CROSS JOIN v2_user u ON u.id=CAST(j.key AS INTEGER)
      CROSS JOIN server_group_members g ON g.server_id=? AND g.group_id=u.group_id
      WHERE u.banned=0 AND u.plan_id IS NOT NULL
      AND (u.expired_at IS NULL OR u.expired_at>?) AND u.u<u.transfer_enable-u.d`;
    statements.push(
      d.statement(
        `DELETE FROM node_online_connection WHERE node_id=? AND ${gate}
        AND user_id NOT IN (SELECT u.id ${eligible})`,
        [node.id, ...gateValues, snapshot, node.id, time],
      ),
    );
    statements.push(
      d.statement(
        `INSERT INTO node_online_connection(node_id,user_id,connections)
      SELECT ?,u.id,CAST(j.value AS INTEGER) ${eligible} AND ${gate}
      ON CONFLICT(node_id,user_id) DO UPDATE SET connections=excluded.connections
      WHERE node_online_connection.connections<>excluded.connections`,
        [node.id, snapshot, node.id, time, ...gateValues],
      ),
    );
  }
  const status = value.status === undefined ? {} : value.status;
  const statusUpdatedAt = Object.keys(status).length ? time : null;
  // Resource samples, metrics and the complete connection snapshot share one
  // row write, but keep independent clocks. Other reports cannot extend leases.
  const updates = ["last_seen_at=excluded.last_seen_at"];
  if (value.status !== undefined)
    updates.push(
      "status_json=excluded.status_json",
      "status_updated_at=excluded.status_updated_at",
    );
  if (value.metrics !== undefined)
    updates.push(
      "metrics_json=excluded.metrics_json",
      "metrics_updated_at=excluded.metrics_updated_at",
    );
  if (value.online !== undefined)
    updates.push("online_updated_at=excluded.online_updated_at");
  statements.push(
    d.statement(
      `INSERT INTO node_status(node_id,last_seen_at,status_json,status_updated_at,metrics_json,metrics_updated_at,online_updated_at)
      SELECT ?,?,?,?,?,?,? WHERE ${gate} ON CONFLICT(node_id) DO UPDATE SET ${updates.join(",")}`,
      [
        node.id,
        time,
        JSON.stringify(status),
        statusUpdatedAt,
        value.metrics === undefined ? null : JSON.stringify(value.metrics),
        value.metrics === undefined ? null : time,
        value.online === undefined ? null : time,
        ...gateValues,
      ],
    ),
  );
  try {
    const result = await d.batch(statements);
    if (
      (result[0]?.results[0] as { authorized?: number } | undefined)
        ?.authorized !== 1
    )
      throw new ApiError(
        409,
        "节点配置已变化，请重新拉取配置后重试",
        "node_config_changed",
      );
    if (
      node.machine_auth &&
      (result[1]?.results[0] as { authorized?: number } | undefined)
        ?.authorized !== 1
    )
      throw new ApiError(
        403,
        "机器凭据或节点绑定已失效",
        "machine_auth_failed",
      );
  } catch (error) {
    if (/node_report_conflict|traffic_report_conflict/.test(String(error)))
      throw new ApiError(
        409,
        "同一上报编号不能携带不同内容",
        "report_id_conflict",
      );
    throw error;
  }
  return batch;
}
