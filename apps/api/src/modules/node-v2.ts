import { Hono, type Context } from "hono";
import { z } from "zod";
import { onlinePayload, safeInt } from "@xboard/contracts";
import type { AppEnv } from "../env";
import { ApiError, constantEqual, digest } from "../lib";
import {
  authenticateNode,
  ingestNodeUpdate,
  nodeAliveList,
  nodeConfig,
  nodeStatusSchema,
  nodeUsers,
  touchNode,
} from "./node-agent";
import type { NodeUpdate } from "./node-agent";
import {
  assertMachine,
  authenticateMachine,
  authenticateMachineNode,
  machineNodes,
  machineStatusSchema,
  reportMachineStatus,
  touchMachine,
} from "./machines";

type RecordValue = Record<string, unknown>;
function record(value: unknown): value is RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
const forbidden = new Set(["__proto__", "prototype", "constructor"]);
function scalar(value: string): unknown {
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return Number(value);
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null") return null;
  return value;
}
/** Parse Laravel-style form nesting without assigning attacker-controlled prototypes. */
function formPayload(text: string): RecordValue {
  const output: RecordValue = Object.create(null) as RecordValue;
  for (const [key, raw] of new URLSearchParams(text)) {
    const head = /^[A-Za-z0-9_]+/.exec(key)?.[0];
    if (!head) throw new ApiError(422, "表单字段格式无效");
    const rest = key.slice(head.length),
      parts = [
        head,
        ...[...rest.matchAll(/\[([^\]]*)\]|\.([A-Za-z0-9_]+)/g)].map(
          (match) => match[1] ?? match[2]!,
        ),
      ];
    if (
      parts.length > 8 ||
      forbidden.has(head) ||
      parts.some((part) => forbidden.has(part)) ||
      rest.replace(/\[[^\]]*\]|\.[A-Za-z0-9_]+/g, "") !== ""
    )
      throw new ApiError(422, "表单字段格式无效");
    let object = output;
    for (let index = 0; index < parts.length; index++) {
      let part = parts[index]!;
      if (part === "") {
        if (index !== parts.length - 1)
          throw new ApiError(422, "表单数组格式无效");
        part = String(Object.keys(object).length);
      }
      if (index === parts.length - 1) {
        if (Object.hasOwn(object, part))
          throw new ApiError(422, "表单字段不能重复");
        if (
          parts.length === 1 &&
          ["traffic", "alive", "online", "status", "metrics"].includes(head)
        ) {
          try {
            object[part] = JSON.parse(raw);
          } catch {
            throw new ApiError(422, "上报字段需要 JSON 对象");
          }
        } else
          object[part] =
            parts.length === 1 &&
            ["token", "node_id", "machine_id", "node_type"].includes(head)
              ? raw
              : scalar(raw);
      } else {
        if (!Object.hasOwn(object, part))
          object[part] = Object.create(null) as RecordValue;
        const nested = object[part];
        if (!record(nested)) throw new ApiError(422, "表单字段结构冲突");
        object = nested;
      }
    }
  }
  return output;
}
function arrayRecord(value: unknown, label: string): RecordValue {
  if (Array.isArray(value) && value.length === 0) return {};
  if (!record(value)) throw new ApiError(422, `${label}需要用户编号映射`);
  return value;
}
function arrayValue(value: unknown): unknown {
  if (!record(value)) return value;
  const keys = Object.keys(value).sort((a, b) => Number(a) - Number(b));
  if (keys.every((key, index) => key === String(index)))
    return keys.map((key) => value[key]);
  return value;
}
function parseTraffic(value: unknown) {
  // Normalize the wire format; Rust validates IDs, counters and report limits.
  return Object.fromEntries(
    Object.entries(arrayRecord(value, "traffic")).map(([uid, amount]) => [
      uid,
      arrayValue(amount),
    ]),
  );
}
function parseAlive(value: unknown) {
  return onlinePayload.parse(
    Object.fromEntries(
      Object.entries(arrayRecord(value, "alive")).map(([uid, ips]) => [
        uid,
        arrayValue(ips),
      ]),
    ),
  );
}
const onlineSchema = z
  .record(z.string().regex(/^[1-9][0-9]{0,9}$/), safeInt)
  .refine(
    (value) => Object.keys(value).length <= 500,
    "Maximum 500 online users per report",
  );
const memory = z.object({
  total: safeInt.default(0),
  used: safeInt.default(0),
});
const reportStatus = z.object({
  cpu: z.number().min(0).max(100).default(0),
  mem: memory.default({ total: 0, used: 0 }),
  swap: memory.default({ total: 0, used: 0 }),
  disk: memory.default({ total: 0, used: 0 }),
  kernel_status: z.boolean().nullable().optional(),
});
const metricNames = new Set([
  "uptime",
  "goroutines",
  "active_connections",
  "total_connections",
  "total_users",
  "active_users",
  "inbound_speed",
  "outbound_speed",
]);
const metricObjects = new Set([
  "cpu_per_core",
  "load",
  "speed_limiter",
  "gc",
  "api",
  "ws",
  "limits",
]);
function boundedMetric(value: unknown, depth = 0): unknown {
  if (depth > 5) throw new ApiError(422, "指标结构过深");
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER)
      throw new ApiError(422, "指标数值超出范围");
    return value;
  }
  if (typeof value === "boolean" || value === null) return value;
  if (typeof value === "string") {
    if (
      new TextEncoder().encode(value).length > 256 ||
      /[\x00-\x1f\x7f]/.test(value)
    )
      throw new ApiError(422, "指标文本无效");
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > 128) throw new ApiError(422, "指标数组过长");
    return value.map((item) => boundedMetric(item, depth + 1));
  }
  if (record(value)) {
    const entries = Object.entries(value);
    if (
      entries.length > 64 ||
      entries.some(([key]) => forbidden.has(key) || key.length > 64)
    )
      throw new ApiError(422, "指标字段过多或无效");
    return Object.fromEntries(
      entries.map(([key, item]) => [key, boundedMetric(item, depth + 1)]),
    );
  }
  throw new ApiError(422, "指标结构无效");
}
export function parseMetrics(value: unknown): RecordValue {
  if (Array.isArray(value) && value.length === 0) return {};
  if (!record(value)) throw new ApiError(422, "metrics需要对象");
  const output: RecordValue = {};
  for (const [key, item] of Object.entries(value)) {
    if (metricNames.has(key)) output[key] = safeInt.parse(item);
    else if (key === "kernel_status") output[key] = z.boolean().parse(item);
    else if (metricObjects.has(key)) {
      if (!record(item) && !Array.isArray(item))
        throw new ApiError(422, "指标分组需要对象或数组");
      output[key] = boundedMetric(item);
    } else throw new ApiError(422, "未知节点指标字段");
  }
  if (new TextEncoder().encode(JSON.stringify(output)).length > 32768)
    throw new ApiError(422, "metrics超过32KiB");
  return output;
}
const inputCache = new WeakMap<Request, RecordValue>();
async function input(c: Context<AppEnv>): Promise<RecordValue> {
  const saved = inputCache.get(c.req.raw);
  if (saved) return saved;
  const values: RecordValue = {};
  for (const [key, list] of Object.entries(c.req.queries())) {
    if (forbidden.has(key)) throw new ApiError(422, "请求字段无效");
    if (list.length !== 1) throw new ApiError(422, "查询字段不能重复");
    values[key] = list[0];
  }
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const text = await c.req.text();
    let payload: unknown = {};
    if (text.trim()) {
      if (
        c.req
          .header("content-type")
          ?.includes("application/x-www-form-urlencoded")
      )
        payload = formPayload(text);
      else {
        try {
          payload = JSON.parse(text);
        } catch {
          throw new ApiError(400, "请求体不是有效 JSON", "invalid_body");
        }
      }
    }
    if (Array.isArray(payload) && payload.length === 0) payload = {};
    if (!record(payload)) throw new ApiError(422, "请求体需要对象");
    for (const [key, value] of Object.entries(payload)) {
      if (forbidden.has(key)) throw new ApiError(422, "请求字段无效");
      if (Object.hasOwn(values, key) && String(values[key]) !== String(value))
        throw new ApiError(422, "查询与正文参数不一致");
      values[key] = value;
    }
  }
  inputCache.set(c.req.raw, values);
  return values;
}
function payload(values: RecordValue): RecordValue {
  return Object.fromEntries(
    Object.entries(values).filter(
      ([key]) => !["node_id", "token", "node_type", "machine_id"].includes(key),
    ),
  );
}

export const nodeV2Routes = new Hono<AppEnv>();
nodeV2Routes.use("*", async (c, next) => {
  const values = await input(c);
  if (Object.keys(values).some((key) => /^machine_id[.[]/.test(key)))
    throw new ApiError(422, "机器编号格式无效");
  const header = c.req.header("authorization");
  let token: unknown = values["token"];
  if (header) {
    if (!/^Bearer\s+\S+$/i.test(header))
      throw new ApiError(403, "节点鉴权失败");
    const bearer = header.replace(/^Bearer\s+/i, "");
    if (token !== undefined && token !== bearer)
      throw new ApiError(422, "节点凭据不一致");
    token = bearer;
  }
  if (typeof token !== "string" || token.length < 16 || token.length > 256)
    throw new ApiError(403, "节点鉴权失败");
  const path = c.req.path.split("/").at(-1),
    rawId = values["node_id"];
  const absent = rawId === undefined || rawId === null || rawId === "";
  const machineEndpoint = /\/machine\/(nodes|status)$/.test(c.req.path);
  if (Object.hasOwn(values, "machine_id") || machineEndpoint) {
    const machine = await authenticateMachine(
      c.env,
      values["machine_id"],
      token,
    );
    c.set("machine", machine);
    let node;
    if (machineEndpoint) {
      if (!absent) throw new ApiError(422, "机器端点不接受节点编号");
    } else if (!(path === "handshake" && absent)) {
      node = await authenticateMachineNode(c.env, machine, rawId);
      c.set("node", node);
    }
    await next();
    if (c.res.status < 400) {
      if (
        (machineEndpoint && path === "nodes") ||
        ["handshake", "config", "user", "alivelist"].includes(path ?? "")
      )
        await assertMachine(c.env, machine, node?.id);
      await touchMachine(c.env, machine);
      if (
        node &&
        ["handshake", "config", "user", "alivelist"].includes(path ?? "")
      )
        await touchNode(c.env, node);
    }
    return;
  }
  if (path === "handshake" && absent) {
    if (
      !c.env.NODE_TOKEN ||
      !constantEqual(await digest(token), await digest(c.env.NODE_TOKEN))
    )
      throw new ApiError(403, "节点鉴权失败");
    await next();
    return;
  }
  if (
    absent ||
    !(typeof rawId === "number" || typeof rawId === "string") ||
    !/^\d+$/.test(String(rawId))
  )
    throw new ApiError(403, "节点鉴权失败");
  const node = await authenticateNode(c.env, Number(rawId), token);
  c.set("node", node);
  await next();
  if (
    c.res.status < 400 &&
    ["handshake", "config", "user", "alivelist"].includes(path ?? "")
  )
    await touchNode(c.env, node);
});
nodeV2Routes.on(["GET", "POST"], "/machine/nodes", async (c) =>
  c.json(await machineNodes(c.env, c.get("machine"))),
);
nodeV2Routes.post("/machine/status", async (c) => {
  await reportMachineStatus(
    c.env,
    c.get("machine"),
    machineStatusSchema.parse(payload(await input(c))),
  );
  return c.json({ data: true });
});
nodeV2Routes.on(["GET", "POST"], "/handshake", (c) => {
  const endpoint = new URL("/api/v2/server/ws", c.get("site").api_url);
  endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
  return c.json({ websocket: { enabled: true, ws_url: endpoint.toString() } });
});
nodeV2Routes.get("/config", nodeConfig);
nodeV2Routes.get("/user", nodeUsers);
nodeV2Routes.get("/alivelist", nodeAliveList);
nodeV2Routes.post("/push", async (c) => {
  const id = await ingestNodeUpdate(
    c.env,
    c.get("node"),
    { traffic: parseTraffic(payload(await input(c))) },
    c.req.raw.headers.get("x-report-id") ?? undefined,
  );
  c.header("X-Report-Id", id);
  return c.json({ data: true });
});
nodeV2Routes.post("/alive", async (c) => {
  await ingestNodeUpdate(c.env, c.get("node"), {
    alive: parseAlive(payload(await input(c))),
  });
  return c.json({ data: true });
});
nodeV2Routes.post("/status", async (c) => {
  await ingestNodeUpdate(c.env, c.get("node"), {
    status: nodeStatusSchema.parse(payload(await input(c))),
  });
  return c.json({ data: true, code: 0, message: "success" });
});
nodeV2Routes.post("/report", async (c) => {
  const raw = payload(await input(c));
  if (
    Object.keys(raw).some(
      (key) =>
        !["traffic", "alive", "online", "status", "metrics"].includes(key),
    )
  )
    throw new ApiError(422, "集中上报包含未知字段");
  const update: NodeUpdate = {};
  if (raw["traffic"] != null) update.traffic = parseTraffic(raw["traffic"]);
  if (raw["alive"] != null) update.alive = parseAlive(raw["alive"]);
  if (raw["online"] != null)
    update.online = onlineSchema.parse(arrayRecord(raw["online"], "online"));
  if (raw["status"] != null) {
    const value =
      Array.isArray(raw["status"]) && raw["status"].length === 0
        ? {}
        : raw["status"];
    update.status = reportStatus.parse(value);
  }
  if (raw["metrics"] != null) update.metrics = parseMetrics(raw["metrics"]);
  // Parse every section before touching heartbeat, usage or online state.
  const id = await ingestNodeUpdate(
    c.env,
    c.get("node"),
    update,
    c.req.raw.headers.get("x-report-id") ?? undefined,
    true,
    raw,
  );
  c.header("X-Report-Id", id);
  return c.json({ data: true });
});
