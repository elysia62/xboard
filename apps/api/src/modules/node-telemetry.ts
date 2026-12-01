import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError, db, now } from "../lib";
import type {
  NodeTelemetry,
  TelemetryNode,
  TelemetryTimestamp,
  TelemetryStatus,
  TelemetryMetrics,
  TelemetryResource,
  NodeOnlineConnections,
  TelemetryNodeList,
} from "../../../../packages/api-client/src/node-telemetry";

const FRESH_SECONDS = 180;
const SUMMARY_LIMIT = 500;
const query = z.object({
  node_id: z.coerce.number().int().min(1).max(2147483647),
  page: z.coerce.number().int().min(1).max(200).default(1),
});
interface NodeRow {
  id: number;
  parent_id: number | null;
  name: string;
  type: string;
  host: string;
  port: number;
  enabled: number;
  machine_id: number | null;
  last_seen_at: number | null;
}
interface DetailRow extends NodeRow {
  status_json: string | null;
  status_updated_at: number | null;
  metrics_json: string | null;
  metrics_updated_at: number | null;
}
const fields =
  "s.id,s.parent_id,s.name,s.type,s.host,s.port,CASE WHEN s.parent_id IS NULL THEN s.enabled ELSE min(s.enabled,coalesce(p.enabled,0)) END AS enabled,s.machine_id,n.last_seen_at";
function nodeView(row: NodeRow, time: number): TelemetryNode {
  const invalid =
    row.last_seen_at !== null &&
    (!Number.isSafeInteger(row.last_seen_at) ||
      row.last_seen_at < 0 ||
      row.last_seen_at > time);
  const recent =
    row.last_seen_at !== null &&
    row.last_seen_at > time - FRESH_SECONDS &&
    row.last_seen_at <= time;
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    host: row.host,
    port: row.port,
    enabled: !!row.enabled,
    machine_id: row.machine_id,
    last_seen_at: row.last_seen_at,
    online: !!row.enabled && recent,
    heartbeat_state: !row.enabled
      ? "disabled"
      : row.last_seen_at === null
        ? "never"
        : invalid
          ? "invalid"
          : recent
            ? "online"
            : "stale",
  };
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function object(raw: string | null): Record<string, unknown> | null {
  if (raw === null || raw.length > 32768) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return record(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
function number(
  value: unknown,
  max = Number.MAX_SAFE_INTEGER,
  integer = false,
): number | null {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= max &&
    (!integer || Number.isSafeInteger(value))
    ? value
    : null;
}
function timestamp(
  raw: string | null,
  at: number | null,
  time: number,
): TelemetryTimestamp {
  if (raw === null || raw === "{}")
    return { state: "missing", updated_at: at, expires_at: null };
  if (
    !object(raw) ||
    (at !== null && (!Number.isSafeInteger(at) || at < 0 || at > time))
  )
    return { state: "invalid", updated_at: at, expires_at: null };
  return {
    state:
      at === null ? "unknown" : at > time - FRESH_SECONDS ? "fresh" : "stale",
    updated_at: at,
    expires_at: at === null ? null : at + FRESH_SECONDS,
  };
}
function resource(
  value: unknown,
  warnings: string[],
): TelemetryResource | null {
  if (!record(value)) return null;
  const total = number(value["total"], Number.MAX_SAFE_INTEGER, true),
    used = number(value["used"], Number.MAX_SAFE_INTEGER, true);
  if (total === null || used === null) {
    warnings.push("invalid_resource");
    return null;
  }
  if (used > total) warnings.push("resource_exceeds_total");
  return { total, used, percent: total > 0 ? (used / total) * 100 : null };
}
function statusView(
  raw: string | null,
  warnings: string[],
): TelemetryStatus | null {
  const value = object(raw);
  if (!value || !Object.keys(value).length) return null;
  const cpu = number(value["cpu"], 100);
  if (value["cpu"] !== undefined && cpu === null) warnings.push("invalid_cpu");
  return {
    cpu,
    mem: resource(value["mem"], warnings),
    swap: resource(value["swap"], warnings),
    disk: resource(value["disk"], warnings),
    kernel_status:
      typeof value["kernel_status"] === "boolean"
        ? value["kernel_status"]
        : null,
  };
}
function metricsView(
  raw: string | null,
  warnings: string[],
): TelemetryMetrics | null {
  const value = object(raw);
  if (!value || !Object.keys(value).length) return null;
  const count = (key: string) => {
    const result = number(value[key], Number.MAX_SAFE_INTEGER, true);
    if (value[key] !== undefined && result === null)
      warnings.push("invalid_metric");
    return result;
  };
  const cores = value["cpu_per_core"];
  const cpu_per_core =
    Array.isArray(cores) &&
    cores.length <= 128 &&
    cores.every((entry) => number(entry, 100) !== null)
      ? (cores as number[])
      : [];
  if (
    cores !== undefined &&
    cpu_per_core.length === 0 &&
    (!Array.isArray(cores) || cores.length > 0)
  )
    warnings.push("invalid_cpu_cores");
  const load = value["load"];
  const loadAt = (index: number, key: string) =>
    number(
      Array.isArray(load) ? load[index] : record(load) ? load[key] : undefined,
    );
  // Only documented numeric fields are returned; arbitrary api/ws strings may contain secrets.
  return {
    uptime: count("uptime"),
    goroutines: count("goroutines"),
    active_connections: count("active_connections"),
    total_connections: count("total_connections"),
    total_users: count("total_users"),
    active_users: count("active_users"),
    inbound_speed: count("inbound_speed"),
    outbound_speed: count("outbound_speed"),
    cpu_per_core,
    load: [loadAt(0, "load1"), loadAt(1, "load5"), loadAt(2, "load15")],
    kernel_status:
      typeof value["kernel_status"] === "boolean"
        ? value["kernel_status"]
        : null,
  };
}
const onlineSql = `FROM node_online_connection o
 JOIN v2_server s ON s.id=o.node_id JOIN node_status n ON n.node_id=s.id
 JOIN v2_server requested ON requested.id=? AND requested.deleted_at IS NULL AND requested.enabled=1
 JOIN v2_user u ON u.id=o.user_id
 JOIN server_group_members g ON g.server_id=s.id AND g.group_id=u.group_id
 WHERE o.node_id=COALESCE(requested.parent_id,requested.id) AND o.seen_at>? AND o.seen_at<=? AND o.connections>0
 AND s.enabled=1 AND s.parent_id IS NULL AND s.deleted_at IS NULL AND n.last_seen_at>? AND n.last_seen_at<=?
 AND u.banned=0 AND u.plan_id IS NOT NULL AND (u.expired_at IS NULL OR u.expired_at>?)
 AND u.u<u.transfer_enable-u.d`;
const onlineValues = (nodeId: number, time: number) => [
  nodeId,
  time - FRESH_SECONDS,
  time,
  time - FRESH_SECONDS,
  time,
  time,
];
export const nodeTelemetryAdminRoutes = new Hono<AppEnv>();
const prefix = "/server/manage/telemetry";
nodeTelemetryAdminRoutes.get(prefix + "/nodes", async (c) => {
  const input = z
    .object({
      page: z.coerce.number().int().min(1).max(200).default(1),
      search: z.string().trim().max(100).default(""),
    })
    .parse(c.req.query());
  const time = now(),
    search = "%" + input.search.replace(/[\\%_]/g, "\\$&") + "%";
  const rows = await db(c.env).all<NodeRow>(
    `SELECT ${fields} FROM v2_server s LEFT JOIN v2_server p ON p.id=s.parent_id AND p.deleted_at IS NULL LEFT JOIN node_status n ON n.node_id=COALESCE(s.parent_id,s.id) WHERE s.deleted_at IS NULL AND s.name LIKE ? ESCAPE '\\' ORDER BY s.id LIMIT 51 OFFSET ?`,
    [search, (input.page - 1) * 50],
  );
  const data: TelemetryNodeList = {
    items: rows.slice(0, 50).map((row) => nodeView(row, time)),
    page: input.page,
    has_more: rows.length > 50,
    server_time: time,
    freshness_seconds: FRESH_SECONDS,
  };
  return c.json({ data });
});
nodeTelemetryAdminRoutes.get(prefix, async (c) => {
  const { node_id } = query.parse(c.req.query()),
    time = now(),
    d = db(c.env);
  const result = await d.batch([
    d.statement(
      `SELECT ${fields},n.status_json,n.status_updated_at,m.metrics_json,m.updated_at AS metrics_updated_at FROM v2_server s LEFT JOIN v2_server p ON p.id=s.parent_id AND p.deleted_at IS NULL LEFT JOIN node_status n ON n.node_id=COALESCE(s.parent_id,s.id) LEFT JOIN node_metrics m ON m.node_id=COALESCE(s.parent_id,s.id) WHERE s.id=? AND s.deleted_at IS NULL`,
      [node_id],
    ),
    d.statement(
      `SELECT o.connections,o.seen_at ${onlineSql} ORDER BY o.seen_at DESC,o.user_id LIMIT ?`,
      [...onlineValues(node_id, time), SUMMARY_LIMIT + 1],
    ),
  ]);
  const row = result[0]?.results[0] as DetailRow | undefined;
  if (!row) throw new ApiError(404, "节点不存在", "node_not_found");
  const records = result[1]?.results as {
    connections: number;
    seen_at: number;
  }[];
  const warnings: string[] = row.parent_id
    ? [
        `此线路共享父节点 #${row.parent_id} 的心跳、资源与在线连接；不作为独立物理设备重复统计。`,
      ]
    : [];
  const status = {
    ...timestamp(row.status_json, row.status_updated_at, time),
    data: statusView(row.status_json, warnings),
  };
  const metrics = {
    ...timestamp(row.metrics_json, row.metrics_updated_at, time),
    data: metricsView(row.metrics_json, warnings),
  };
  const summary = records.slice(0, SUMMARY_LIMIT);
  const total = summary
    .reduce((sum, value) => sum + BigInt(value.connections), 0n)
    .toString();
  const data: NodeTelemetry = {
    node: nodeView(row, time),
    server_time: time,
    freshness_seconds: FRESH_SECONDS,
    status,
    metrics,
    connections: {
      users: summary.length,
      connections: total,
      capped: records.length > SUMMARY_LIMIT,
      sampled_limit: SUMMARY_LIMIT,
      expires_at: Math.min(
        time + FRESH_SECONDS,
        ...summary.map((item) => item.seen_at + FRESH_SECONDS),
      ),
    },
    warnings: [...new Set(warnings)],
  };
  return c.json({ data });
});
nodeTelemetryAdminRoutes.get(prefix + "/online", async (c) => {
  const { node_id, page } = query.parse(c.req.query()),
    time = now(),
    d = db(c.env);
  const result = await d.batch([
    d.statement("SELECT id FROM v2_server WHERE id=? AND deleted_at IS NULL", [
      node_id,
    ]),
    d.statement(
      `SELECT o.user_id,u.email,o.connections,o.seen_at ${onlineSql} ORDER BY o.seen_at DESC,o.user_id LIMIT 51 OFFSET ?`,
      [...onlineValues(node_id, time), (page - 1) * 50],
    ),
  ]);
  if (!result[0]?.results.length)
    throw new ApiError(404, "节点不存在", "node_not_found");
  const rows = result[1]?.results as {
    user_id: number;
    email: string;
    connections: number;
    seen_at: number;
  }[];
  const data: NodeOnlineConnections = {
    node_id,
    server_time: time,
    freshness_seconds: FRESH_SECONDS,
    page,
    has_more: rows.length > 50,
    items: rows
      .slice(0, 50)
      .map((row) => ({ ...row, expires_at: row.seen_at + FRESH_SECONDS })),
  };
  return c.json({ data });
});
