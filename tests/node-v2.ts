import { required } from "./test-types.ts";
import type { SqlValue, SqlRow } from "./test-types.ts";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { installSchema } from "./sql.ts";
import { seedSite } from "./site-fixture.ts";

const temporary = await mkdtemp(join(tmpdir(), "xboard-node-v2-"));
const build = fileURLToPath(new URL("../build/worker/", import.meta.url));
const files = (await readdir(build)).filter((name) =>
  /\.(js|mjs|wasm)$/.test(name),
);
const entry = files.find((name) => /^index\.(m?js)$/.test(name));
assert.ok(entry, "Build Worker before this test");
const token = randomBytes(32).toString("hex"),
  privateToken = randomBytes(32).toString("hex");
const digest = (v: string) => createHash("sha256").update(v).digest("hex");
const mf = new Miniflare({
  modulesRoot: build,
  modules: [
    { type: "ESModule", path: join(build, entry) },
    ...files
      .filter((name) => name !== entry)
      .map((name) => ({
        type: name.endsWith(".wasm")
          ? ("CompiledWasm" as const)
          : ("ESModule" as const),
        path: join(build, name),
      })),
  ],
  compatibilityDate: "2026-11-17",
  d1Persist: temporary,
  d1Databases: ["DB"],
  kvNamespaces: ["CACHE"],
  bindings: {
    ENVIRONMENT: "development",
    NODE_TOKEN: token,
  },
  outboundService: () => {
    throw new Error("V2 node regression forbids external requests");
  },
});
interface CallOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  query?: Record<string, unknown>;
}
interface ReportResult {
  data: boolean;
  code: number;
  message: string;
  error?: { code: string; message: string };
}
const base = "/api/v2/server";
async function call(
  path: string,
  { method = "GET", body, headers = {}, query = {} }: CallOptions = {},
) {
  const params = new URLSearchParams(
    Object.entries(query).map(([key, value]) => [key, String(value)]),
  );
  const response = await mf.dispatchFetch(
    "https://api.test" + path + (params.size ? "?" + params : ""),
    {
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined
        ? {}
        : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    },
  );
  return response;
}
async function api<T = unknown>(
  path: string,
  options: CallOptions = {},
  expected = 200,
) {
  const response = await call(path, options);
  const text = await response.text();
  assert.equal(response.status, expected, path + ": " + text);
  return {
    body: text ? (JSON.parse(text) as T) : null,
    headers: response.headers,
  };
}
const nodeQuery = (node = 1, credential = token) => ({
  node_id: node,
  token: credential,
});
const status = (cpu = 12) => ({
  cpu,
  mem: { total: 1000, used: 100 },
  swap: { total: 0, used: 0 },
  disk: { total: 10000, used: 200 },
});
async function report(
  value: unknown,
  id?: string,
  query = nodeQuery(),
  expected = 200,
) {
  return api<ReportResult>(
    base + "/report",
    {
      method: "POST",
      body: value,
      query,
      headers: id === undefined ? {} : { "x-report-id": id },
    },
    expected,
  );
}
try {
  const d = await mf.getD1Database("DB");
  const run = (sql: string, ...args: SqlValue[]) =>
      d
        .prepare(sql)
        .bind(...args)
        .run(),
    one = <T = SqlRow>(sql: string, ...args: SqlValue[]) =>
      d
        .prepare(sql)
        .bind(...args)
        .first<T>(),
    all = async <T = SqlRow>(sql: string, ...args: SqlValue[]) =>
      (
        await d
          .prepare(sql)
          .bind(...args)
          .all<T>()
      ).results;
  await installSchema(d);
  await seedSite(d);
  await run(
    "INSERT INTO v2_server_group(id,name) VALUES(1,'Nodes'),(2,'Outside')",
  );
  await run(
    "INSERT INTO v2_plan(id,name,group_id,transfer_enable) VALUES(1,'Fixture',1,1000000)",
  );
  for (let id = 1; id <= 5; id++)
    await run(
      "INSERT INTO v2_user(id,email,password,uuid,token,plan_id,group_id,transfer_enable,expired_at,device_limit,banned) VALUES(?,?,?,?,?,1,?,1000000,unixepoch()+86400,3,?)",
      id,
      `nodev2${id}@example.test`,
      "unused",
      randomUUID(),
      randomBytes(32).toString("hex"),
      id === 2 ? 2 : 1,
      +(id === 3 || id === 4),
    );
  await run(
    "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids,rate_bps,enabled,token_hash) VALUES(1,'Public','vmess','127.0.0.1',1443,1443,'[1]',15000,1,NULL),(2,'Private','vmess','127.0.0.1',1444,1444,'[1]',10000,1,?),(3,'Disabled','vmess','127.0.0.1',1445,1445,'[1]',10000,0,NULL)",
    digest(privateToken),
  );
  const snapshot = async () => ({
    users: await all<{ id: number; u: number; d: number }>(
      "SELECT id,u,d FROM v2_user ORDER BY id",
    ),
    traffic: await all<{
      id: number;
      node_id: number;
      batch_id: string;
      user_id: number;
      raw_u: number;
      raw_d: number;
      billed_u: number;
      billed_d: number;
      rate_bps: number;
      created_at: number;
    }>("SELECT * FROM traffic_event ORDER BY id"),
    batches: await all<{
      node_id: number;
      batch_id: string;
      payload_hash: string;
      created_at: number;
      ingest_owner: string;
    }>("SELECT * FROM traffic_batch ORDER BY node_id,batch_id"),
    reports: await all<{
      node_id: number;
      report_id: string;
      payload_hash: string;
      ingest_owner: string;
      created_at: number;
    }>("SELECT * FROM node_report_batch ORDER BY node_id,report_id"),
    devices: await all<{
      node_id: number;
      user_id: number;
      ip: string;
      seen_at: number;
    }>("SELECT * FROM online_device ORDER BY node_id,user_id,ip"),
    connections: await all<{
      node_id: number;
      user_id: number;
      connections: number;
    }>("SELECT * FROM node_online_connection ORDER BY node_id,user_id"),
    status: await all<{
      node_id: number;
      last_seen_at: number;
      status_json: string;
      status_updated_at: number | null;
      metrics_json: string | null;
      metrics_updated_at: number | null;
      online_updated_at: number | null;
    }>("SELECT * FROM node_status ORDER BY node_id"),
  });

  assert.deepEqual(
    (await api(base + "/handshake", { query: { token } })).body,
    { websocket: { enabled: true, ws_url: "wss://api.test/api/v2/server/ws" } },
  );
  assert.deepEqual(
    (await api(base + "/handshake", { method: "POST", body: { token } })).body,
    { websocket: { enabled: true, ws_url: "wss://api.test/api/v2/server/ws" } },
  );
  await api(base + "/handshake", {}, 403);
  await api(base + "/handshake", { query: { token: privateToken } }, 403);
  await api(base + "/handshake", { query: nodeQuery(2) }, 403);
  await api(base + "/handshake", { query: nodeQuery(2, privateToken) });
  await api(base + "/handshake", { query: nodeQuery(3) }, 403);
  await api(base + "/handshake", { query: nodeQuery(999) }, 403);
  await api(base + "/handshake", { query: { token, machine_id: "" } }, 403);
  await api(
    base + "/handshake",
    { method: "POST", body: { token, machine_id: 0 } },
    403,
  );
  await api(base + "/config", { query: { token } }, 403);
  await api(base + "/config", { query: nodeQuery(2) }, 403);
  await api(base + "/config", { query: nodeQuery(2, privateToken) });
  await api(base + "/config", { query: nodeQuery(3) }, 403);
  await api(
    base + "/config",
    {
      query: nodeQuery(),
      headers: { authorization: "Bearer " + privateToken },
    },
    422,
  );
  await api(
    base + "/report",
    {
      method: "POST",
      query: nodeQuery(),
      body: { node_id: 2, traffic: { 1: [1, 2] } },
    },
    422,
  );
  await api(
    base + "/machine/nodes",
    { method: "POST", body: { token, machine_id: 1 } },
    403,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM node_status WHERE node_id IN(3,999)",
      ),
    ).n,
    0,
  );
  console.log(
    "✓ exact handshake contract, no-node global auth, independent node credentials, disabled nodes and invalid machine credential rejection",
  );

  const legacy = await api("/api/v1/server/UniProxy/config", {
    query: nodeQuery(),
  });
  const v2config = await api(base + "/config", { query: nodeQuery() });
  assert.deepEqual(v2config.body, legacy.body);
  const users = await api<{
    users: {
      id: number;
      uuid: string;
      speed_limit: number;
      device_limit: number;
    }[];
  }>(base + "/user", { query: nodeQuery() });
  assert.deepEqual(
    required(users.body).users.map((user) => user.id),
    [1, 5],
  );
  assert.equal(users.headers.get("cache-control"), "no-store");
  await run("UPDATE node_status SET last_seen_at=1 WHERE node_id=1");
  await api(
    base + "/user",
    {
      query: nodeQuery(),
      headers: { "if-none-match": "W/" + users.headers.get("etag") },
    },
    304,
  );
  assert.ok(
    required(
      await one<{ last_seen_at: number }>(
        "SELECT last_seen_at FROM node_status WHERE node_id=1",
      ),
    ).last_seen_at > 1,
  );
  const formStatus = new URLSearchParams({
    token,
    node_id: "1",
    cpu: "10.5",
    "mem[total]": "1000",
    "mem[used]": "50",
    "swap[total]": "0",
    "swap[used]": "0",
    "disk[total]": "10000",
    "disk[used]": "100",
  });
  assert.deepEqual(
    (
      await api(base + "/status", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: formStatus.toString(),
      })
    ).body,
    { data: true, code: 0, message: "success" },
  );
  await api(base + "/status", {
    method: "POST",
    body: { ...status(), token, node_id: 1 },
  });
  await api(base + "/handshake", {
    method: "POST",
    body: new URLSearchParams({ token }).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });
  console.log(
    "✓ shared V1/V2 configuration and filtered users, weak ETag heartbeat, JSON and Laravel form authentication/status",
  );

  const value = {
    traffic: { 1: [10, 20], 2: [30, 40] },
    alive: {
      1: ["192.0.2.10", "2001:db8::1"],
      2: ["192.0.2.20"],
      3: ["192.0.2.30"],
      4: ["192.0.2.40"],
    },
    online: { 1: 3, 2: 10, 3: 4, 4: 2 },
    status: { ...status(19), kernel_status: true },
    metrics: {
      uptime: 120,
      goroutines: 42,
      active_connections: 3,
      total_connections: 8,
      total_users: 2,
      active_users: 1,
      inbound_speed: 100,
      outbound_speed: 200,
      cpu_per_core: [4.5, 6],
      load: { load1: 0.25, load5: 0.2 },
      gc: { count: 2, pause_ns: 10 },
      api: { requests: 20 },
      ws: { connected: false },
      limits: { users: 100 },
      speed_limiter: { enabled: true },
      kernel_status: true,
    },
  };
  const concurrent = await Promise.all(
    Array.from({ length: 12 }, () => report(value, "batch-concurrent")),
  );
  assert.ok(
    concurrent.every(
      (result) =>
        required(result.body).data === true &&
        result.headers.get("x-report-id") === "batch-concurrent",
    ),
  );
  assert.deepEqual(
    await one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=1"),
    {
      u: 15,
      d: 30,
    },
  );
  assert.deepEqual(
    await one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=2"),
    {
      u: 0,
      d: 0,
    },
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM traffic_event WHERE batch_id='batch-concurrent'",
      ),
    ).n,
    1,
  );
  assert.equal(
    required(
      await one<{ n: number }>("SELECT COUNT(*) AS n FROM node_report_batch"),
    ).n,
    1,
  );
  assert.equal(
    required(
      await one<{ n: number }>("SELECT COUNT(*) AS n FROM online_device"),
    ).n,
    2,
  );
  assert.deepEqual(
    await all<{ user_id: number; connections: number }>(
      "SELECT user_id,connections FROM node_online_connection",
    ),
    [{ user_id: 1, connections: 3 }],
  );
  assert.equal(
    JSON.parse(
      required(
        required(
          await one<{ metrics_json: string | null }>(
            "SELECT metrics_json FROM node_status WHERE node_id=1",
          ),
        ).metrics_json,
      ),
    ).gc.count,
    2,
  );
  assert.deepEqual(
    (await api(base + "/alivelist", { query: nodeQuery() })).body,
    { alive: { 1: 2 } },
  );
  const stable = await snapshot();
  const mutations: ((
    v: typeof value & { status: typeof value.status & { extra?: string } },
  ) => void)[] = [
    (v) => {
      v.traffic[1][0] = required(v.traffic[1][0]) + 1;
    },
    (v) => (v.alive[1] = ["192.0.2.99"]),
    (v) => v.status.cpu++,
    (v) => v.metrics.uptime++,
    (v) => v.online[1]++,
    (v) => (v.status.extra = "unknown-but-different"),
  ];
  for (const mutation of mutations) {
    const conflict = structuredClone(value);
    mutation(conflict);
    const response = await report(
      conflict,
      "batch-concurrent",
      nodeQuery(),
      409,
    );
    assert.equal(
      required(required(response.body).error).code,
      "report_id_conflict",
    );
    assert.deepEqual(await snapshot(), stable);
  }
  const reordered = Object.fromEntries(Object.entries(value).reverse());
  await report(reordered, "batch-concurrent");
  assert.deepEqual(await snapshot(), stable);
  const latest = {
    alive: { 1: ["192.0.2.88"] },
    online: { 1: 1 },
    status: status(88),
    metrics: { uptime: 999 },
  };
  await report(latest, "batch-latest");
  const newState = await snapshot();
  await report(value, "batch-concurrent");
  assert.deepEqual(
    await snapshot(),
    newState,
    "old successful retry must not resurrect old online snapshots or heartbeat",
  );
  console.log(
    "✓ twelve combined retries charge once; every section participates in conflict identity and old reports cannot overwrite newer snapshots",
  );

  let previous = await snapshot();
  await report(
    { ...value, status: { cpu: 101 } },
    "invalid-cpu",
    nodeQuery(),
    422,
  );
  assert.deepEqual(await snapshot(), previous);
  await report(
    { ...value, alive: { 1: ["not-an-ip"] } },
    "invalid-ip",
    nodeQuery(),
    422,
  );
  assert.deepEqual(await snapshot(), previous);
  await report(
    { ...value, online: { 1: -1 } },
    "invalid-online",
    nodeQuery(),
    422,
  );
  assert.deepEqual(await snapshot(), previous);
  await report(
    { ...value, metrics: { uptime: -1 } },
    "invalid-metrics",
    nodeQuery(),
    422,
  );
  assert.deepEqual(await snapshot(), previous);
  await report(
    { ...value, metrics: { api: "unexpected scalar" } },
    "invalid-shape",
    nodeQuery(),
    422,
  );
  assert.deepEqual(await snapshot(), previous);
  await report(
    {
      traffic: { 1: [Number.MAX_SAFE_INTEGER, 1] },
      alive: { 1: ["192.0.2.1"] },
    },
    "overflow",
    nodeQuery(),
    422,
  );
  assert.deepEqual(await snapshot(), previous);
  await report(value, "invalid report id", nodeQuery(), 422);
  assert.deepEqual(await snapshot(), previous);
  await report(
    {
      traffic: Object.fromEntries(
        Array.from({ length: 501 }, (_, i) => [i + 1, [1, 2]]),
      ),
    },
    "oversize",
    nodeQuery(),
    422,
  );
  assert.deepEqual(await snapshot(), previous);
  await api(
    base + "/report",
    { method: "POST", query: nodeQuery(), body: "{" },
    400,
  );
  assert.deepEqual(await snapshot(), previous);
  await api(
    base + "/report",
    {
      method: "POST",
      query: nodeQuery(),
      body: JSON.stringify({ metrics: { api: { text: "x".repeat(270000) } } }),
    },
    413,
  );
  assert.deepEqual(await snapshot(), previous);
  await run(
    "CREATE TRIGGER fixture_v2_failure BEFORE UPDATE ON node_status WHEN NEW.metrics_updated_at>=0 BEGIN SELECT RAISE(ABORT,'fixture_combined_failure'); END",
  );
  await report(value, "db-failure", nodeQuery(), 422);
  assert.deepEqual(
    await snapshot(),
    previous,
    "D1 failure rolls back traffic, report claim, devices, connections and heartbeat together",
  );
  await run("DROP TRIGGER fixture_v2_failure");
  await report(value, "db-failure");
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM node_report_batch WHERE report_id='db-failure'",
      ),
    ).n,
    1,
  );
  console.log(
    "✓ every section validates before writes; overflow, malformed/oversize bodies and injected database failure preserve all state atomically",
  );

  const before = required(
    await one<{ u: number }>("SELECT u FROM v2_user WHERE id=1"),
  ).u;
  const unkeyed1 = await report({ traffic: { 1: [2, 0] } }),
    unkeyed2 = await report({ traffic: { 1: [2, 0] } });
  assert.notEqual(
    unkeyed1.headers.get("x-report-id"),
    unkeyed2.headers.get("x-report-id"),
  );
  assert.equal(
    required(await one<{ u: number }>("SELECT u FROM v2_user WHERE id=1")).u,
    before + 6,
    "legacy requests lacking an ID are distinct deltas",
  );
  await report(
    { traffic: { 1: [2, 0] } },
    required(unkeyed1.headers.get("x-report-id")),
  );
  assert.equal(
    required(await one<{ u: number }>("SELECT u FROM v2_user WHERE id=1")).u,
    before + 6,
  );
  await api("/api/v1/server/UniProxy/push", {
    method: "POST",
    query: nodeQuery(),
    body: { 1: [4, 6] },
    headers: { "x-report-id": "cross-version" },
  });
  const afterV1 = await one<{ u: number; d: number }>(
    "SELECT u,d FROM v2_user WHERE id=1",
  );
  previous = await snapshot();
  await report(
    { traffic: { 1: [5, 6] }, status: status(99) },
    "cross-version",
    nodeQuery(),
    409,
  );
  assert.deepEqual(await snapshot(), previous);
  await report({ traffic: { 1: [4, 6] }, status: status(33) }, "cross-version");
  assert.deepEqual(
    await one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=1"),
    afterV1,
  );
  await api(base + "/push", {
    method: "POST",
    body: { token, node_id: 1, 1: [4, 6] },
    headers: { "x-report-id": "cross-version" },
  });
  assert.deepEqual(
    await one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=1"),
    afterV1,
  );
  await api(
    "/api/v1/server/UniProxy/push",
    {
      method: "POST",
      query: nodeQuery(),
      body: { 1: [5, 6] },
      headers: { "x-report-id": "cross-version" },
    },
    409,
  );
  console.log(
    "✓ no-ID legacy reports preserve delta semantics; echoed IDs and V1/V2 retries share the same charging identity",
  );

  const form = new URLSearchParams({
    token,
    node_id: "1",
    "traffic[1][0]": "8",
    "traffic[1][1]": "10",
    "alive[1][]": "2001:db8::2",
    "online[1]": "2",
    "status[cpu]": "8.5",
    "metrics[uptime]": "123",
    "metrics[api][requests]": "4",
  });
  await api(base + "/report", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-report-id": "form-report",
    },
    body: form.toString(),
  });
  assert.equal(
    JSON.parse(
      required(
        await one<{ status_json: string }>(
          "SELECT status_json FROM node_status WHERE node_id=1",
        ),
      ).status_json,
    ).cpu,
    8.5,
  );
  assert.equal(
    JSON.parse(
      required(
        required(
          await one<{ metrics_json: string | null }>(
            "SELECT metrics_json FROM node_status WHERE node_id=1",
          ),
        ).metrics_json,
      ),
    ).api.requests,
    4,
  );
  await api(base + "/report", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      token,
      node_id: "1",
      traffic: JSON.stringify({ 1: [1, 1] }),
      alive: JSON.stringify({ 1: ["192.0.2.1"] }),
    }).toString(),
  });
  previous = await snapshot();
  await api(
    base + "/report",
    {
      method: "POST",
      query: nodeQuery(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "traffic[__proto__][x]=1",
    },
    422,
  );
  assert.deepEqual(await snapshot(), previous);
  await api(
    base + "/report",
    {
      method: "POST",
      query: nodeQuery(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "traffic[1][0]=1&traffic[1][0]=2",
    },
    422,
  );
  assert.deepEqual(await snapshot(), previous);
  await api(base + "/alive", {
    method: "POST",
    body: { token, node_id: 1, 1: ["2001:db8::3"] },
  });
  assert.deepEqual(
    (await api(base + "/alivelist", { query: nodeQuery() })).body,
    { alive: { 1: 1 } },
  );
  await report({ alive: {}, online: {}, metrics: {} }, "empty-snapshots");
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM online_device WHERE node_id=1",
      ),
    ).n,
    0,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM node_online_connection WHERE node_id=1",
      ),
    ).n,
    0,
  );
  assert.equal(
    required(
      await one<{ metrics_json: string | null }>(
        "SELECT metrics_json FROM node_status WHERE node_id=1",
      ),
    ).metrics_json,
    "{}",
  );
  console.log(
    "✓ Laravel nested form/JSON fields, direct legacy endpoints and bounded telemetry snapshots; prototype/duplicate form inputs rejected",
  );

  await report({ traffic: { 2: [50, 60] } }, "outside-group");
  await run("UPDATE v2_user SET group_id=1 WHERE id=2");
  await report({ traffic: { 2: [50, 60] } }, "outside-group");
  assert.deepEqual(
    await one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=2"),
    {
      u: 0,
      d: 0,
    },
  );
  const sameNodePayload = { traffic: { 1: [1, 1] } };
  await report(sameNodePayload, "node-scope", nodeQuery(1));
  await report(sameNodePayload, "node-scope", nodeQuery(2, privateToken));
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM node_report_batch WHERE report_id='node-scope'",
      ),
    ).n,
    2,
  );
  await run(
    "UPDATE v2_user SET u=0,d=0,traffic_epoch=traffic_epoch+1 WHERE id=1",
  );
  await report(value, "batch-concurrent");
  assert.deepEqual(
    await one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=1"),
    {
      u: 0,
      d: 0,
    },
  );
  await run(
    "UPDATE v2_server SET token_hash=? WHERE id=1",
    digest(privateToken),
  );
  previous = await snapshot();
  await report(value, "rotated", nodeQuery(), 403);
  assert.deepEqual(await snapshot(), previous);
  await report({ status: status(1) }, "rotated", nodeQuery(1, privateToken));
  console.log(
    "✓ report ownership survives group reassignment and usage reset; IDs are node-scoped and token rotation rejects old global credentials",
  );
  console.log(
    "V2 node integration passed. Only temporary D1 and local workerd were used.",
  );
} finally {
  await mf.dispose();
  await rm(temporary, { recursive: true, force: true });
}
