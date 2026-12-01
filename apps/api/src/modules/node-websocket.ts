import { Hono } from "hono";
import { z } from "zod";
import { id, onlinePayload, trafficPayload } from "@xboard/contracts";
import type { AppEnv } from "../env";
import { ApiError, db, digest, now } from "../lib";
import { nodeIntervals } from "../lib/node-intervals";
import {
  authenticateNode,
  ingestNodeUpdate,
  nodeConfiguration,
  nodeUserList,
  nodeStatusSchema,
  touchNode,
  type AuthenticatedNode,
} from "./node-agent";
import {
  authenticateMachine,
  authenticateMachineNode,
  machineNodeList,
  touchMachine,
} from "./machines";
import { parseMetrics } from "./node-v2";

const frame = z.strictObject({
  event: z.enum([
    "pong",
    "request.sync",
    "request.devices",
    "report.devices",
    "node.status",
    "report.traffic",
  ]),
  data: z.record(z.string(), z.unknown()).optional(),
  report_id: z
    .string()
    .regex(/^[a-zA-Z0-9_.:-]{1,100}$/)
    .optional(),
});
const MAX_NODES = 32;
const MAX_FRAME = 256 * 1024;
const MAX_SNAPSHOT = 2 * 1024 * 1024;
const PING_MS = 25_000;
// This limits memory in one isolate, not a global authorization or delivery lock.
let connections = 0;

export const nodeWebSocketRoutes = new Hono<AppEnv>();
nodeWebSocketRoutes.get("/ws", async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket")
    return c.json(
      {
        error: { code: "upgrade_required", message: "需要 WebSocket Upgrade" },
      },
      426,
    );
  if (c.req.header("origin"))
    throw new ApiError(403, "节点通道不接受浏览器连接");
  for (const [key, values] of Object.entries(c.req.queries())) {
    if (
      !["node_id", "machine_id", "token"].includes(key) ||
      values.length !== 1
    )
      throw new ApiError(422, "节点连接参数无效");
  }
  const bearer = c.req.header("authorization"),
    supplied = c.req.query("token");
  if (bearer && !/^Bearer\s+\S+$/i.test(bearer))
    throw new ApiError(403, "节点鉴权失败");
  const token = bearer?.replace(/^Bearer\s+/i, "") ?? supplied ?? "";
  if (
    token.length < 16 ||
    token.length > 256 ||
    (supplied && supplied !== token)
  )
    throw new ApiError(403, "节点鉴权失败");
  const machineId = c.req.query("machine_id"),
    nodeId = c.req.query("node_id");
  if ((machineId === undefined) === (nodeId === undefined))
    throw new ApiError(422, "提供一个节点编号或机器编号");

  async function authorizedNodes(): Promise<AuthenticatedNode[]> {
    if (machineId !== undefined) {
      const machine = await authenticateMachine(c.env, machineId, token);
      const nodes = await machineNodeList(c.env, machine);
      if (nodes.length > MAX_NODES)
        throw new ApiError(
          413,
          "单连接最多同步 32 个节点，请拆分机器或使用 HTTP",
        );
      const result = [];
      for (const node of nodes)
        result.push(await authenticateMachineNode(c.env, machine, node.id));
      await touchMachine(c.env, machine);
      return result;
    }
    if (!/^[1-9]\d*$/.test(nodeId ?? ""))
      throw new ApiError(403, "节点鉴权失败");
    return [await authenticateNode(c.env, Number(nodeId), token)];
  }
  const initial = await authorizedNodes();
  if (connections >= 128)
    return c.json({ error: { code: "busy", message: "请稍后重连" } }, 503);
  const pair = new WebSocketPair(),
    server = pair[1];
  server.accept();
  connections++;
  let closed = false,
    pending = 0,
    chain = Promise.resolve(),
    lastPong = Date.now();
  let rateAt = Date.now(),
    messages = 0;
  const hashes = new Map<string, string>();
  let membership = "",
    lastSync = 0;
  function stop(code?: number, reason = "") {
    if (closed) return;
    closed = true;
    connections--;
    clearInterval(timer);
    hashes.clear();
    if (code !== undefined) {
      try {
        server.close(code, reason);
      } catch {
        /* Peer already closed. */
      }
    }
  }
  function send(event: string, data: unknown) {
    if (closed) return;
    const text = JSON.stringify({ event, data, timestamp: now() });
    if (new TextEncoder().encode(text).length > MAX_SNAPSHOT)
      throw new ApiError(413, "同步快照超过 2 MiB，请拆分权限组");
    server.send(text);
  }
  async function changed(
    event: string,
    data: Record<string, unknown>,
    nid?: number,
  ) {
    const payload = {
      ...data,
      ...(machineId !== undefined && nid ? { node_id: nid } : {}),
    };
    const key = event + ":" + (nid ?? 0),
      hash = await digest(JSON.stringify(payload));
    if (hashes.get(key) !== hash) {
      send(event, payload);
      hashes.set(key, hash);
    }
  }
  async function devices(
    node: AuthenticatedNode,
    users: Awaited<ReturnType<typeof nodeUserList>>,
  ) {
    const rows = await db(c.env).all<{ user_id: number; ip: string }>(
      `SELECT DISTINCT o.user_id,o.ip FROM online_device o JOIN v2_server s ON s.id=o.node_id
       JOIN v2_user u ON u.id=o.user_id JOIN server_group_members g ON g.server_id=o.node_id AND g.group_id=u.group_id
       WHERE o.user_id IN (SELECT value FROM json_each(?)) AND o.seen_at>?
       AND s.enabled=1 AND s.deleted_at IS NULL AND u.banned=0 AND u.plan_id IS NOT NULL
       AND (u.expired_at IS NULL OR u.expired_at>?) AND u.u<u.transfer_enable-u.d LIMIT 10001`,
      [JSON.stringify(users.map((u) => u.id)), now() - 180, now()],
    );
    if (rows.length > 10000)
      throw new ApiError(413, "设备快照超过上限，请使用 HTTP");
    const byUser: Record<string, string[]> = Object.create(null) as Record<
      string,
      string[]
    >;
    for (const row of rows) (byUser[row.user_id] ??= []).push(row.ip);
    await changed("sync.devices", { users: byUser }, node.id);
  }
  async function sync(nodes: AuthenticatedNode[], force = false) {
    if (closed || (!force && Date.now() - lastSync < 10_000)) return;
    lastSync = Date.now();
    const ids = nodes.map((n) => n.id).join(",");
    if (machineId !== undefined && membership !== ids) {
      await changed("sync.nodes", {
        nodes: nodes.map((n) => ({ id: n.id, type: n.type, name: n.name })),
      });
      for (const key of hashes.keys()) {
        const nid = Number(key.split(":")[1]);
        if (nid && !nodes.some((node) => node.id === nid)) hashes.delete(key);
      }
    }
    membership = ids;
    // All nodes in this synchronization share one configuration snapshot.
    // Read again on the next sync; never retain settings across messages.
    const intervals = nodes.length ? await nodeIntervals(c.env) : undefined;
    for (const node of nodes) {
      if (closed) return;
      // Reuse HTTP assembly, including routes, parent authorization and protocol settings.
      const config = await nodeConfiguration(c.env, node, intervals),
        users = await nodeUserList(c.env, node);
      await changed("sync.config", { config }, node.id);
      await changed("sync.users", { users }, node.id);
      await devices(node, users);
      await touchNode(c.env, node);
    }
  }
  function failed(error: unknown) {
    if (closed) return;
    const code =
      error instanceof ApiError
        ? error.status
        : error instanceof z.ZodError
          ? 422
          : 500;
    // Do not echo credential-bearing messages, SQL or raw validation inputs.
    try {
      send("error", {
        code,
        message:
          code === 403
            ? "节点凭据或归属已失效"
            : "节点消息处理失败，请重新连接",
      });
    } catch {
      /* Closed socket. */
    }
    stop(
      code === 403 ? 4403 : code === 413 ? 4409 : 4400,
      "Reconnect and resynchronize",
    );
  }
  function enqueue(task: () => Promise<void>) {
    if (closed) return;
    if (++pending > 8) {
      stop(4429, "Too many queued messages");
      return;
    }
    chain = chain
      .then(async () => {
        if (!closed) await task();
      })
      .catch(failed)
      .finally(() => {
        pending--;
      });
  }
  const timer = setInterval(() => {
    if (Date.now() - lastPong > 75_000) {
      stop(4408, "Heartbeat timeout");
      return;
    }
    try {
      send("ping", {});
    } catch (error) {
      failed(error);
    }
  }, PING_MS);
  server.addEventListener("close", () => stop());
  server.addEventListener("error", () => stop());
  server.addEventListener("message", (event) => {
    if (closed) return;
    if (
      typeof event.data !== "string" ||
      new TextEncoder().encode(event.data).length > MAX_FRAME
    ) {
      stop(4409, "Only JSON text up to 256 KiB");
      return;
    }
    if (Date.now() - rateAt >= 60_000) {
      rateAt = Date.now();
      messages = 0;
    }
    if (++messages > 120) {
      stop(4429, "Message rate exceeded");
      return;
    }
    const text = event.data;
    enqueue(async () => {
      const message = frame.parse(JSON.parse(text));
      // Every incoming message revalidates current credentials and machine membership.
      const nodes = await authorizedNodes();
      if (message.event === "pong" || message.event === "request.sync") {
        lastPong = Date.now();
        await sync(nodes, message.event === "request.sync");
        return;
      }
      const data = message.data ?? {};
      const selected =
        machineId !== undefined ? id.parse(data["node_id"]) : nodes[0]!.id;
      const node = nodes.find((n) => n.id === selected);
      if (
        !node ||
        (data["node_id"] !== undefined && Number(data["node_id"]) !== node.id)
      )
        throw new ApiError(403, "节点不属于该连接");
      const payload = Object.fromEntries(
        Object.entries(data).filter(([key]) => key !== "node_id"),
      );
      switch (message.event) {
        case "report.devices":
          await ingestNodeUpdate(c.env, node, {
            alive: onlinePayload.parse(payload["devices"] ?? payload),
          });
          break;
        case "node.status":
          if (Object.hasOwn(payload, "cpu"))
            await ingestNodeUpdate(c.env, node, {
              status: nodeStatusSchema.parse(payload),
            });
          else
            await ingestNodeUpdate(c.env, node, {
              metrics: parseMetrics(payload),
            });
          break;
        case "report.traffic":
          if (!message.report_id)
            throw new ApiError(422, "流量消息必须提供持久 report_id");
          await ingestNodeUpdate(
            c.env,
            node,
            { traffic: trafficPayload.parse(payload["traffic"] ?? payload) },
            message.report_id,
          );
          send("report.ack", {
            report_id: message.report_id,
            ...(machineId !== undefined ? { node_id: node.id } : {}),
          });
          break;
        case "request.devices":
          hashes.delete("sync.devices:" + node.id);
          await devices(node, await nodeUserList(c.env, node));
          break;
      }
    });
  });
  send(
    "auth.success",
    machineId === undefined
      ? { node_id: initial[0]!.id }
      : {
          machine_id: Number(machineId),
          node_ids: initial.map((node) => node.id),
        },
  );
  enqueue(() => sync(initial, true));
  return new Response(null, { status: 101, webSocket: pair[0] });
});
