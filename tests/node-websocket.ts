import type { WebSocket } from "miniflare";
import type { MachineCredential } from "@xboard/api-client";
import type { nodeConfiguration } from "../apps/api/src/modules/node-agent.ts";
import { required } from "./test-types.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness, A } from "./harness.ts";

const h = await harness();
interface EventData {
  "auth.success": {
    node_id?: number;
    node_ids?: number[];
    machine_id?: number;
  };
  "sync.config": { config: Awaited<ReturnType<typeof nodeConfiguration>> };
  "sync.users": {
    users: {
      id: number;
      uuid: string;
      speed_limit: number;
      device_limit: number;
    }[];
  };
  "sync.devices": { users: Record<string, string[]> };
  "sync.nodes": { nodes: { id: number; type: string; name: string }[] };
  "report.ack": { report_id: string };
  error: { code: number; message: string };
  ping: Record<string, never>;
}
type SocketMessage = {
  [E in keyof EventData]: { event: E; data: EventData[E] };
}[keyof EventData];
const sockets: WebSocket[] = [];
function messages(ws: WebSocket) {
  const queued: SocketMessage[] = [],
    waiters: {
      event: keyof EventData;
      resolve: (value: SocketMessage) => void;
      timer: ReturnType<typeof setTimeout>;
    }[] = [];
  ws.addEventListener("message", (event) => {
    assert.equal(typeof event.data, "string");
    const value = JSON.parse(event.data as string) as SocketMessage,
      index = waiters.findIndex((w) => w.event === value.event);
    if (index >= 0) {
      const w = required(waiters.splice(index, 1)[0]);
      clearTimeout(w.timer);
      w.resolve(value);
    } else queued.push(value);
  });
  return async <E extends keyof EventData>(
    event: E,
  ): Promise<Extract<SocketMessage, { event: E }>> => {
    const at = queued.findIndex((v) => v.event === event);
    const value =
      at >= 0
        ? required(queued.splice(at, 1)[0])
        : await new Promise<SocketMessage>((resolve, reject) => {
            waiters.push({
              event,
              resolve,
              timer: setTimeout(
                () =>
                  reject(
                    new Error(
                      "Missing event " + event + ": " + JSON.stringify(queued),
                    ),
                  ),
                10000,
              ),
            });
          });
    assert.equal(value.event, event);
    return value as Extract<SocketMessage, { event: E }>;
  };
}
async function connect(query: Record<string, string>) {
  const r = await h.mf.dispatchFetch(
    "https://api.test/api/v2/server/ws?" + new URLSearchParams(query),
    { headers: { Upgrade: "websocket" } },
  );
  assert.equal(r.status, 101, r.status === 101 ? "" : await r.text());
  const ws = r.webSocket;
  assert.ok(ws);
  const next = messages(ws);
  ws.accept();
  sockets.push(ws);
  return { ws, next };
}
try {
  await h.grant(2);
  await h.api(A + "/server/manage/save", 1, {
    name: "socket",
    code: "ws-上海",
    type: "vmess",
    host: "socket.example.test",
    port: 443,
    server_port: 1443,
    group_ids: [1],
  });
  const node = await h.one<{ id: number }>(
    "SELECT id FROM v2_server WHERE name='socket'",
  );
  const base = { node_id: "ws-上海", token: h.nodeToken };
  assert.equal(
    (
      await h.mf.dispatchFetch(
        "https://api.test/api/v2/server/ws?" + new URLSearchParams(base),
      )
    ).status,
    426,
  );
  assert.equal(
    (
      await h.mf.dispatchFetch(
        "https://api.test/api/v2/server/ws?" +
          new URLSearchParams({ ...base, token: "x".repeat(32) }),
        { headers: { Upgrade: "websocket" } },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await h.mf.dispatchFetch(
        "https://api.test/api/v2/server/ws?" + new URLSearchParams(base),
        { headers: { Upgrade: "websocket", Origin: "https://panel.test" } },
      )
    ).status,
    403,
  );
  const { ws, next } = await connect(base);
  assert.equal((await next("auth.success")).data.node_id, required(node).id);
  assert.equal((await next("sync.config")).data.config.server_port, 1443);
  assert.equal(required((await next("sync.users")).data.users[0]).id, 2);
  await next("sync.devices");
  const report = randomUUID();
  for (let i = 0; i < 2; i++) {
    ws.send(
      JSON.stringify({
        event: "report.traffic",
        report_id: report,
        data: { traffic: { 2: [11, 22] } },
      }),
    );
    assert.equal((await next("report.ack")).data.report_id, report);
  }
  assert.deepEqual(
    await h.one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=2"),
    {
      u: 11,
      d: 22,
    },
  );
  for (const traffic of [
    { 2: [-1, 1] },
    { 2: [1, "2"] },
    { 2147483648: [1, 2] },
    [],
  ] as const) {
    const invalid = await connect(base);
    await invalid.next("auth.success");
    await invalid.next("sync.config");
    await invalid.next("sync.users");
    await invalid.next("sync.devices");
    const closed = new Promise((resolve) =>
      invalid.ws.addEventListener("close", resolve, { once: true }),
    );
    const invalidReport = randomUUID();
    invalid.ws.send(
      JSON.stringify({
        event: "report.traffic",
        report_id: invalidReport,
        data: { traffic },
      }),
    );
    assert.equal((await invalid.next("error")).data.code, 422);
    await closed;
    assert.equal(
      required(
        await h.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM traffic_batch WHERE batch_id=?",
          invalidReport,
        ),
      ).n,
      0,
    );
    assert.deepEqual(
      await h.one<{ u: number; d: number }>(
        "SELECT u,d FROM v2_user WHERE id=2",
      ),
      {
        u: 11,
        d: 22,
      },
    );
  }
  ws.send(
    JSON.stringify({ event: "report.devices", data: { 2: ["198.51.100.2"] } }),
  );
  ws.send(JSON.stringify({ event: "request.devices" }));
  assert.deepEqual((await next("sync.devices")).data.users[2], [
    "198.51.100.2",
  ]);
  const resource = {
    cpu: 12,
    mem: { total: 1024, used: 128 },
    swap: { total: 0, used: 0 },
    disk: { total: 2048, used: 256 },
  };
  const readTelemetry = () =>
    h.one<{
      status_json: string;
      status_updated_at: number | null;
      metrics_json: string | null;
      metrics_updated_at: number | null;
      online_updated_at: number | null;
    }>(
      "SELECT status_json,status_updated_at,metrics_json,metrics_updated_at,online_updated_at FROM node_status WHERE node_id=?",
      required(node).id,
    );
  ws.send(JSON.stringify({ event: "node.status", data: resource }));
  ws.send(JSON.stringify({ event: "request.devices" }));
  await next("sync.devices");
  await h.run(
    "UPDATE node_status SET status_updated_at=unixepoch()-500,online_updated_at=unixepoch()-180 WHERE node_id=?",
    required(node).id,
  );
  const oldTelemetry = await readTelemetry();
  ws.send(JSON.stringify({ event: "node.status", data: { uptime: 123 } }));
  ws.send(JSON.stringify({ event: "request.devices" }));
  await next("sync.devices");
  const metricTelemetry = await readTelemetry();
  assert.deepEqual(
    JSON.parse(required(required(metricTelemetry).metrics_json)),
    { uptime: 123 },
  );
  assert.equal(
    required(metricTelemetry).status_json,
    required(oldTelemetry).status_json,
  );
  assert.equal(
    required(metricTelemetry).status_updated_at,
    required(oldTelemetry).status_updated_at,
  );
  assert.equal(
    required(metricTelemetry).online_updated_at,
    required(oldTelemetry).online_updated_at,
  );
  assert.ok(
    required(required(metricTelemetry).metrics_updated_at) >=
      Math.floor(Date.now() / 1000) - 5,
  );
  ws.send(JSON.stringify({ event: "node.status", data: resource }));
  ws.send(JSON.stringify({ event: "request.devices" }));
  await next("sync.devices");
  const updatedTelemetry = await readTelemetry();
  assert.deepEqual(
    JSON.parse(required(updatedTelemetry).status_json),
    resource,
  );
  assert.ok(
    required(required(updatedTelemetry).status_updated_at) >
      required(required(metricTelemetry).status_updated_at),
  );
  assert.equal(
    required(updatedTelemetry).metrics_json,
    required(metricTelemetry).metrics_json,
  );
  assert.equal(
    required(updatedTelemetry).metrics_updated_at,
    required(metricTelemetry).metrics_updated_at,
  );
  assert.equal(
    required(updatedTelemetry).online_updated_at,
    required(metricTelemetry).online_updated_at,
  );
  await h.api(A + "/user/update", 1, { id: 2, banned: true });
  ws.send(JSON.stringify({ event: "request.sync" }));
  assert.deepEqual((await next("sync.users")).data.users, []);
  const closed = new Promise((resolve) =>
    ws.addEventListener("close", resolve, { once: true }),
  );
  await h.api(A + "/server/manage/rotateToken", 1, { id: required(node).id });
  ws.send(JSON.stringify({ event: "pong" }));
  assert.equal((await next("error")).data.code, 403);
  await closed;
  console.log(
    "✓ WebSocket auth/full snapshots, report retry deduplication, devices, banned-user sync and live token revocation",
  );

  await h.run(
    "UPDATE v2_server SET token_hash=NULL WHERE id=?",
    required(node).id,
  );
  const rebound = await connect(base);
  await rebound.next("auth.success");
  await rebound.next("sync.devices");
  await h.run("UPDATE v2_server SET code=NULL WHERE id=?", required(node).id);
  await h.api(A + "/server/manage/save", 1, {
    name: "replacement",
    code: base.node_id,
    type: "vmess",
    host: "edge.test",
    port: 443,
    server_port: 443,
    group_ids: [1],
  });
  rebound.ws.send(JSON.stringify({ event: "request.sync" }));
  assert.equal((await rebound.next("error")).data.code, 403);

  const created = await h.api<MachineCredential>(
    A + "/server/machine/save",
    1,
    {
      name: "ws machine",
      host: "machine.example.test",
      is_active: true,
    },
  );
  const machine = await h.one<{ id: number }>(
    "SELECT id FROM v2_server_machine WHERE name='ws machine'",
  );
  const secret =
    created.token ??
    (
      await h.api<MachineCredential>(A + "/server/machine/rotateToken", 1, {
        id: required(machine).id,
      })
    ).token;
  await h.run(
    "UPDATE v2_server SET machine_id=? WHERE id=?",
    required(machine).id,
    required(node).id,
  );
  const conn = await connect({
    machine_id: String(required(machine).id),
    token: secret,
  });
  assert.deepEqual((await conn.next("auth.success")).data.node_ids, [
    required(node).id,
  ]);
  await conn.next("sync.config");
  await conn.next("sync.users");
  await conn.next("sync.devices");
  await h.run(
    "UPDATE v2_server SET machine_id=NULL WHERE id=?",
    required(node).id,
  );
  conn.ws.send(JSON.stringify({ event: "request.sync" }));
  let members = await conn.next("sync.nodes");
  if (members.data.nodes.length) members = await conn.next("sync.nodes");
  assert.deepEqual(members.data.nodes, []);
  conn.ws.send(
    JSON.stringify({
      event: "report.devices",
      data: { node_id: required(node).id, devices: { 2: [] } },
    }),
  );
  assert.equal((await conn.next("error")).data.code, 403);
  console.log(
    "✓ machine multiplexing revalidates ownership and removes detached nodes",
  );
} finally {
  for (const ws of sockets) {
    try {
      ws.close(1000);
    } catch {}
  }
  await h.dispose();
}
