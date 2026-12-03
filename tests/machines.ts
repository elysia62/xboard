import type {
  Machine,
  MachineCredential,
  MachineNode,
  MachineLoadSample,
} from "@xboard/api-client";
import type { Browser } from "@playwright/test";
import { required } from "./test-types.ts";
import type { SqlValue, SqlRow, ApiEnvelope } from "./test-types.ts";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { installSchema } from "./sql.ts";
import { seedSite } from "./site-fixture.ts";
import { serveWorker, createAssets, browserOptions } from "./worker-server.ts";

const temporary = await mkdtemp(join(tmpdir(), "xboard-machines-"));
const build = fileURLToPath(new URL("../build/worker/", import.meta.url));
const files = (await readdir(build)).filter((name) =>
  /\.(js|mjs|wasm)$/.test(name),
);
const entry = files.find((name) => /^index\.(m?js)$/.test(name));
assert.ok(entry, "Build Worker first");
const globalToken = randomBytes(32).toString("hex"),
  privateToken = randomBytes(32).toString("hex");
const session = randomBytes(32).toString("hex"),
  userSession = randomBytes(32).toString("hex");
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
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
  ...(process.argv.includes("--browser")
    ? { serviceBindings: { ASSETS: await createAssets() } }
    : {}),
  d1Persist: temporary,
  d1Databases: ["DB"],
  kvNamespaces: ["CACHE"],
  bindings: {
    ENVIRONMENT: "development",
    NODE_TOKEN: globalToken,
  },
  outboundService: () => {
    throw new Error("Machine test forbids external requests");
  },
});
const A = "/api/v2/admin/server/machine",
  V = "/api/v2/server";
interface CallOptions {
  body?: unknown;
  token?: string;
  query?: Record<string, unknown>;
  headers?: Record<string, string>;
  method?: string;
}
async function call<T = unknown>(
  path: string,
  { body, token, query = {}, headers = {}, method }: CallOptions = {},
  expected = 200,
) {
  const params = new URLSearchParams(
    Object.entries(query).map(([key, value]) => [key, String(value)]),
  );
  const response = await mf.dispatchFetch(
    "https://api.test" + path + (params.size ? "?" + params : ""),
    {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(token ? { authorization: "Bearer " + token } : {}),
        ...headers,
      },
      ...(body === undefined
        ? {}
        : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    },
  );
  const text = await response.text();
  assert.equal(response.status, expected, path + ": " + text);
  return text ? (JSON.parse(text) as T) : null;
}
const admin = async <T = unknown>(
  path: string,
  body?: unknown,
  expected = 200,
) =>
  required(
    await call<ApiEnvelope<T>>(A + path, { body, token: session }, expected),
  );
let workerServer: Awaited<ReturnType<typeof serveWorker>> | undefined,
  browser: Browser | undefined;
try {
  const d = await mf.getD1Database("DB");
  const run = (sql: string, ...values: SqlValue[]) =>
    d
      .prepare(sql)
      .bind(...values)
      .run();
  const one = <T = SqlRow>(sql: string, ...values: SqlValue[]) =>
    d
      .prepare(sql)
      .bind(...values)
      .first<T>();
  const all = async <T = SqlRow>(sql: string, ...values: SqlValue[]) =>
    (
      await d
        .prepare(sql)
        .bind(...values)
        .all<T>()
    ).results;
  await installSchema(d);
  await seedSite(d);
  await run("INSERT INTO v2_server_group(id,name) VALUES(1,'Machines')");
  await run(
    `INSERT INTO v2_plan(id,name,group_id,transfer_enable) VALUES(1,'Machine fixture',1,1000000)`,
  );
  for (let id = 1; id <= 2; id++) {
    await run(
      "INSERT INTO v2_user(id,email,password,uuid,token,is_admin,plan_id,group_id,transfer_enable,expired_at) VALUES(?,?,?,?,?,?,1,1,1000000,unixepoch()+86400)",
      id,
      `machine${id}@example.test`,
      "unused",
      randomUUID(),
      randomBytes(32).toString("hex"),
      +(id === 1),
    );
    await run(
      "INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,unixepoch(),unixepoch()+3600)",
      hash(id === 1 ? session : userSession),
      id,
    );
  }
  await call(A + "/fetch", {}, 401);
  await call(A + "/fetch", { token: userSession }, 403);
  await call(
    A + "/save",
    { token: userSession, body: { name: "Forbidden" } },
    403,
  );
  const first = (
    await admin<MachineCredential>("/save", {
      name: "Machine A",
      notes: "local fixture",
    })
  ).data;
  const second = (
    await admin<MachineCredential>("/save", {
      name: "Machine B",
      is_active: true,
    })
  ).data;
  assert.match(first.token, /^[a-f0-9]{64}$/);
  assert.equal(
    first.install_command,
    `curl -fsSL https://raw.githubusercontent.com/cedar2025/xboard-node/dev/install.sh | sudo bash -s -- --mode machine --panel 'https://api.test' --token '${first.token}' --machine-id ${first.id}`,
  );
  assert.equal(
    required(
      await one<{ token_hash: string }>(
        "SELECT token_hash FROM v2_server_machine WHERE id=?",
        first.id,
      ),
    ).token_hash,
    hash(first.token),
  );
  const listed = (await admin<Machine[]>("/fetch")).data;
  assert.equal(listed.length, 2);
  assert.equal(required(listed[0]).is_active, true);
  assert.equal(required(listed[0]).servers_count, 0);
  assert.ok(!JSON.stringify(listed).includes(first.token));
  assert.ok(listed.every((machine) => !("install_command" in machine)));
  assert.ok(!JSON.stringify(listed).includes(hash(first.token)));
  await admin("/getToken", { id: first.id }, 409);
  await admin("/installCommand", { id: first.id }, 409);
  await admin<MachineCredential>("/save", { id: 99999, name: "Missing" }, 404);
  console.log(
    "✓ machine administration requires admin; credential is hashed and revealed once",
  );

  const settings = { tls: { enabled: false } };
  async function saveNode(
    id: number,
    machineId: number | null | undefined,
    extra: Record<string, unknown> = {},
  ) {
    const existing = await one<{ revision: number }>(
      "SELECT revision FROM v2_server WHERE id=?",
      id,
    );
    return call("/api/v2/admin/server/manage/save", {
      token: session,
      body: {
        ...(existing ? { id, revision: existing.revision } : {}),
        name: `Node ${id}`,
        type: "vmess",
        host: "127.0.0.1",
        port: 1440 + id,
        server_port: 1440 + id,
        group_ids: [1],
        protocol_settings: settings,
        ...(machineId === undefined ? {} : { machine_id: machineId }),
        ...extra,
      },
    });
  }
  await saveNode(1, first.id);
  await saveNode(2, first.id, { enabled: false });
  await saveNode(3, second.id);
  await saveNode(4, null);
  await run("UPDATE v2_server SET token_hash=? WHERE id=1", hash(privateToken));
  await saveNode(1, undefined);
  assert.equal(
    required(
      await one<{ machine_id: number | null }>(
        "SELECT machine_id FROM v2_server WHERE id=1",
      ),
    ).machine_id,
    first.id,
    "Editing other fields preserves the machine binding",
  );
  await call(
    "/api/v2/admin/server/manage/save",
    {
      token: session,
      body: {
        id: 1,
        revision: required(
          await one<{ revision: number }>(
            "SELECT revision FROM v2_server WHERE id=1",
          ),
        ).revision,
        name: "Bad",
        type: "vmess",
        host: "127.0.0.1",
        port: 1441,
        server_port: 1441,
        group_ids: [1],
        machine_id: 9999,
      },
    },
    422,
  );
  const q = (machine = first, nodeId?: number) => ({
    machine_id: String(machine.id),
    token: machine.token,
    ...(nodeId === undefined ? {} : { node_id: String(nodeId) }),
  });
  assert.deepEqual(
    await call<{
      nodes: { id: number; type: string; name: string }[];
      base_config: { push_interval: number; pull_interval: number };
    }>(V + "/machine/nodes", { body: q() }),
    {
      nodes: [{ id: 1, type: "vmess", name: "Node 1" }],
      base_config: { push_interval: 120, pull_interval: 120 },
    },
  );
  assert.equal(
    (await admin<MachineNode[]>(`/nodes?machine_id=${first.id}`)).data.length,
    2,
    "Admin sees disabled bound nodes",
  );
  assert.equal(
    required((await admin<Machine[]>("/fetch")).data[0]).servers_count,
    2,
  );
  await call(V + "/handshake", { body: q() });
  await call(V + "/config", { query: q(first, 1) });
  assert.equal(
    required(
      await call<{ users: { id: number }[] }>(V + "/user", {
        query: q(first, 1),
      }),
    ).users.length,
    2,
  );
  await call(V + "/config", { query: q(first, 2) }, 403);
  await call(V + "/config", { query: q(first, 3) }, 403);
  await call(V + "/config", { query: q(first, 4) }, 403);
  await call(
    V + "/config",
    { query: { machine_id: first.id, node_id: 1, token: globalToken } },
    403,
  );
  await call(
    V + "/config",
    { query: { machine_id: first.id, node_id: 1, token: privateToken } },
    403,
  );
  await call(V + "/config", { query: { node_id: 1, token: globalToken } }, 403);
  await call(V + "/config", { query: { node_id: 1, token: privateToken } });
  await call(V + "/config", { query: { node_id: 4, token: globalToken } });
  await call<{
    nodes: { id: number; type: string; name: string }[];
    base_config: { push_interval: number; pull_interval: number };
  }>(V + "/machine/nodes", { body: { token: globalToken } }, 403);
  await call(
    V + "/handshake",
    { body: { token: globalToken, machine_id: "" } },
    403,
  );
  await call<{
    nodes: { id: number; type: string; name: string }[];
    base_config: { push_interval: number; pull_interval: number };
  }>(V + "/machine/nodes", { body: q(first, 1) }, 422);
  await call(
    "/api/v1/server/UniProxy/config",
    { query: { node_id: 1, token: privateToken, machine_id: first.id } },
    403,
  );
  console.log(
    "✓ machine discovery, enabled/bound node isolation and independent token coexistence",
  );

  const form = new URLSearchParams(q()).toString();
  await call<{
    nodes: { id: number; type: string; name: string }[];
    base_config: { push_interval: number; pull_interval: number };
  }>(V + "/machine/nodes", {
    body: form,
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });
  await call(V + "/config", {
    token: first.token,
    query: { machine_id: first.id, node_id: 1 },
  });
  await call(V + "/config", { token: second.token, query: q(first, 1) }, 422);
  await call(
    V + "/machine/nodes",
    { query: { machine_id: first.id }, body: q(second) },
    422,
  );
  await call(
    V + "/machine/nodes",
    { body: { machine_id: { nested: first.id }, token: first.token } },
    403,
  );
  const time = Math.floor(Date.now() / 1000);
  await run(
    "UPDATE v2_server_machine SET last_seen_at=? WHERE id=?",
    time,
    first.id,
  );
  await Promise.all(
    Array.from({ length: 8 }, () =>
      call<{
        nodes: { id: number; type: string; name: string }[];
        base_config: { push_interval: number; pull_interval: number };
      }>(V + "/machine/nodes", { query: q() }),
    ),
  );
  assert.equal(
    required(
      await one<{ last_seen_at: number | null }>(
        "SELECT last_seen_at FROM v2_server_machine WHERE id=?",
        first.id,
      ),
    ).last_seen_at,
    time,
  );
  await run(
    "UPDATE v2_server_machine SET last_seen_at=? WHERE id=?",
    time - 61,
    first.id,
  );
  await call<{
    nodes: { id: number; type: string; name: string }[];
    base_config: { push_interval: number; pull_interval: number };
  }>(V + "/machine/nodes", { query: q() });
  assert.ok(
    required(
      required(
        await one<{ last_seen_at: number | null }>(
          "SELECT last_seen_at FROM v2_server_machine WHERE id=?",
          first.id,
        ),
      ).last_seen_at,
    ) >= time,
  );
  console.log(
    "✓ query/JSON/form/Bearer authentication and heartbeat throttling",
  );

  const report = {
    traffic: { 2: [100, 200] },
    alive: { 2: ["192.0.2.4"] },
    online: { 2: 1 },
    status: { cpu: 17 },
    metrics: { uptime: 20 },
  };
  const send = (body: unknown, id: string, expected = 200, machine = first) =>
    call(
      V + "/report",
      { query: q(machine, 1), body, headers: { "x-report-id": id } },
      expected,
    );
  await Promise.all(
    Array.from({ length: 8 }, () => send(report, "machine-batch")),
  );
  assert.deepEqual(
    await one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=2"),
    {
      u: 100,
      d: 200,
    },
  );
  await send({ ...report, online: { 2: 2 } }, "machine-batch", 409);
  const before = await all<{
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
  }>("SELECT * FROM traffic_event");
  await send({ ...report, status: { cpu: 101 } }, "invalid-report", 422);
  assert.deepEqual(
    await all<{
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
    }>("SELECT * FROM traffic_event"),
    before,
  );
  await call(V + "/alive", { query: q(first, 1), body: { 2: ["192.0.2.6"] } });
  assert.equal(
    required(
      await call<{ alive: Record<string, number> }>(V + "/alivelist", {
        query: q(first, 1),
      }),
    ).alive["2"],
    undefined,
    "Device limit zero does not request alive counts",
  );
  console.log(
    "✓ machine reports reuse atomic billing, validation and retry deduplication",
  );

  // Force a binding change inside the report transaction, between authentication and accounting.
  await run(
    "CREATE TRIGGER fixture_machine_rebind AFTER INSERT ON node_report_batch WHEN NEW.report_id='rebind-during-report' BEGIN UPDATE v2_server SET machine_id=NULL WHERE id=NEW.node_id; END",
  );
  await send(report, "rebind-during-report");
  assert.deepEqual(
    await one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=2"),
    { u: 100, d: 200 },
    "Every write rechecks machine binding inside transaction",
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM traffic_batch WHERE batch_id='rebind-during-report'",
      ),
    ).n,
    0,
  );
  await run("DROP TRIGGER fixture_machine_rebind");
  await saveNode(1, second.id);
  await send(report, "old-machine-after-rebind", 403);
  await call(V + "/config", { query: q(second, 1) });
  await saveNode(1, first.id);
  const rotated = (
    await admin<MachineCredential>("/resetToken", { id: first.id })
  ).data;
  await call(V + "/config", { query: q(first, 1) }, 403);
  first.token = rotated.token;
  await call(V + "/config", { query: q(first, 1) });
  await admin<MachineCredential>("/save", {
    id: first.id,
    name: "Machine A",
    is_active: false,
  });
  await call(V + "/handshake", { query: q() }, 403);
  await send(report, "disabled-machine", 403);
  await call(V + "/config", { query: { node_id: 1, token: privateToken } });
  await admin<MachineCredential>("/save", {
    id: first.id,
    name: "Machine A",
    is_active: true,
  });
  await saveNode(1, first.id, { enabled: false });
  await call(V + "/config", { query: q(first, 1) }, 403);
  await saveNode(1, first.id);
  console.log(
    "✓ rotation, rebinding, disabled machines/nodes and transactional credential fencing",
  );

  const status = {
    cpu: 12.5,
    mem: { total: 1000, used: 200 },
    net: { in_speed: 20.5, out_speed: 30.25 },
  };
  const uploadStatus = (body?: unknown, expected = 200) =>
    call(V + "/machine/status", { query: q(), body }, expected);
  await uploadStatus({ ...status, cpu: 101 }, 422);
  assert.equal(
    required(
      await one<{ last_load_at: number }>(
        "SELECT last_load_at FROM v2_server_machine WHERE id=?",
        first.id,
      ),
    ).last_load_at,
    0,
  );
  await uploadStatus(status);
  const savedLoad = await one<{
    load_status: string | null;
    last_load_at: number;
  }>(
    "SELECT load_status,last_load_at FROM v2_server_machine WHERE id=?",
    first.id,
  );
  assert.equal(JSON.parse(required(required(savedLoad).load_status)).cpu, 12.5);
  assert.deepEqual(JSON.parse(required(required(savedLoad).load_status)).swap, {
    total: 0,
    used: 0,
  });
  await Promise.all(
    Array.from({ length: 8 }, () => uploadStatus({ ...status, cpu: 80 })),
  );
  assert.deepEqual(
    await one<{ load_status: string | null; last_load_at: number }>(
      "SELECT load_status,last_load_at FROM v2_server_machine WHERE id=?",
      first.id,
    ),
    savedLoad,
  );
  let history = (
    await admin<MachineLoadSample[]>(`/history?machine_id=${first.id}`)
  ).data;
  assert.equal(history.length, 1);
  assert.equal(required(history[0]).net_out_speed, 30.25);
  await admin<MachineLoadSample[]>(
    `/history?machine_id=${first.id}&limit=1441`,
    undefined,
    422,
  );
  await uploadStatus(
    new URLSearchParams({
      cpu: "17.5",
      "mem[total]": "2000",
      "mem[used]": "300",
    }).toString(),
    400,
  );
  await call(V + "/machine/status", {
    body: new URLSearchParams({
      ...q(),
      cpu: "17.5",
      "mem[total]": "2000",
      "mem[used]": "300",
    }).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });
  const minute = Math.floor(time / 60) * 60;
  await run(
    `WITH RECURSIVE times(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM times WHERE n<1439)
    INSERT OR REPLACE INTO v2_server_machine_load_history(machine_id,slot,cpu,mem_total,mem_used,disk_total,disk_used,recorded_at)
    SELECT ?,((?-n*60)/60)%1440,1,100,1,100,1,?-n*60 FROM times`,
    first.id,
    minute - 86400,
    minute - 86400,
  );
  await run("UPDATE v2_server_machine SET last_load_at=0 WHERE id=?", first.id);
  await uploadStatus(status);
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM v2_server_machine_load_history WHERE machine_id=?",
        first.id,
      ),
    ).n,
    1440,
  );
  history = (
    await admin<MachineLoadSample[]>(
      `/loadHistory?machine_id=${first.id}&limit=1440`,
    )
  ).data;
  assert.equal(
    history.length,
    1,
    "Old physical ring slots are never returned beyond 24h",
  );
  assert.equal(required(history[0]).cpu, 12.5);
  console.log(
    "✓ fractional load values, form payloads, one sample/minute and 1440-slot bounded history",
  );

  const audit = await all<{
    id: number;
    actor_id: number | null;
    action: string;
    target: string;
    detail: string;
    created_at: number;
  }>("SELECT * FROM audit_log WHERE action LIKE 'machine.%'");
  assert.ok(audit.length >= 5);
  for (const secret of [
    first.token,
    second.token,
    hash(first.token),
    hash(second.token),
  ] as const)
    assert.ok(
      !JSON.stringify(audit).includes(secret),
      "Audit must not contain credentials",
    );
  await admin("/drop", { id: first.id });
  assert.equal(
    required(
      await one<{ machine_id: number | null }>(
        "SELECT machine_id FROM v2_server WHERE id=1",
      ),
    ).machine_id,
    null,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM v2_server_machine_load_history WHERE machine_id=?",
        first.id,
      ),
    ).n,
    0,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM traffic_event WHERE node_id=1",
      ),
    ).n,
    1,
    "Deletion retains usage evidence",
  );
  await call(V + "/config", { query: q(first, 1) }, 403);
  await call(V + "/config", { query: { node_id: 1, token: privateToken } });
  await admin<MachineNode[]>(`/nodes?machine_id=${first.id}`, undefined, 404);
  console.log(
    "✓ machine deletion detaches nodes, clears samples and retains usage/audit evidence",
  );

  await saveNode(5, second.id);
  await call(V + "/report", {
    query: q(second, 5),
    body: { traffic: { 2: [10, 20] } },
    headers: { "x-report-id": "archived-node-report" },
  });
  const archived = await one<{ id: number; revision: number }>(
    "SELECT id,revision FROM v2_server WHERE id=5",
  );
  await call("/api/v2/admin/server/manage/drop", {
    token: session,
    body: { ...archived, request_id: randomUUID() },
  });
  // A retained historical binding (e.g. from a backup) must not resurrect an
  // archived node in either administrative counts or machine discovery.
  await run("UPDATE v2_server SET machine_id=? WHERE id=5", second.id);
  assert.deepEqual(
    (await admin<MachineNode[]>(`/nodes?machine_id=${second.id}`)).data.map(
      (node) => node.id,
    ),
    [3],
  );
  assert.equal(
    required(
      (await admin<Machine[]>("/fetch")).data.find(
        (machine) => machine.id === second.id,
      ),
    ).servers_count,
    1,
  );
  assert.deepEqual(
    required(
      await call<{
        nodes: { id: number; type: string; name: string }[];
        base_config: { push_interval: number; pull_interval: number };
      }>(V + "/machine/nodes", { query: q(second) }),
    ).nodes.map((node) => node.id),
    [3],
  );
  await call(V + "/config", { query: q(second, 5) }, 403);
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM traffic_event WHERE node_id=5",
      ),
    ).n,
    1,
  );
  assert.equal(
    required(
      await one<{ raw_u: number }>(
        "SELECT raw_u FROM user_traffic_daily WHERE node_id=5",
      ),
    ).raw_u,
    10,
  );
  assert.ok(
    required(
      await one<{ deleted_at: number | null }>(
        "SELECT deleted_at FROM v2_server WHERE id=5",
      ),
    ).deleted_at,
  );
  console.log(
    "✓ archived nodes are excluded from machine counts, admin lists and discovery while traffic history survives",
  );

  if (process.argv.includes("--browser")) {
    const { chromium, expect } = await import("@playwright/test");
    const errors: string[] = [];
    workerServer = await serveWorker({
      worker: () => mf,

      onError: (error) => errors.push(String(error)),
    });
    const origin = workerServer.origin;
    browser = await chromium.launch(browserOptions);
    const page = await browser.newPage();
    await page.context().addCookies([
      {
        name: "xboard_session",
        value: session,
        url: origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.abort(),
    );
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(origin + "/admin/machines");
    await expect(
      page.getByRole("heading", { name: "服务器管理", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "添加服务器", exact: true }).click();
    await page
      .getByRole("textbox", { name: "服务器名称", exact: true })
      .fill("Browser machine");
    await page
      .getByRole("textbox", { name: "备注", exact: true })
      .fill("UI fixture");
    await page.getByRole("button", { name: "提交", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "新机器密钥" })).toHaveValue(
      /^[a-f0-9]{64}$/,
    );
    await page.getByRole("button", { name: "我已保存", exact: true }).click();
    const row = page.getByRole("row").filter({ hasText: "Browser machine" });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    await page.getByRole("checkbox", { name: "启用服务器" }).uncheck();
    await page.getByRole("button", { name: "更新", exact: true }).click();
    await expect(row.getByText("已禁用", { exact: true })).toBeVisible();
    await row.getByRole("button", { name: "重置 Token", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "重置 Token", exact: true })
      .click();
    await expect(
      page.getByRole("textbox", { name: "新机器密钥" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "我已保存", exact: true }).click();
    await row.getByRole("button", { name: "服务器详情", exact: true }).click();
    await expect(
      page.getByText("暂无绑定节点。", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    // The node editor must persist a binding and return it after a refresh.
    const uiMachine = await one<{ id: number }>(
      "SELECT id FROM v2_server_machine WHERE name='Browser machine'",
    );
    await page.goto(origin + "/admin/servers");
    const nodeRow = page
      .getByRole("row")
      .filter({ has: page.getByText("Node 4", { exact: true }) });
    await nodeRow
      .getByRole("button", { name: "操作 Node 4", exact: true })
      .click();
    await nodeRow.getByRole("button", { name: "编辑", exact: true }).click();
    await page
      .getByRole("combobox", { name: "绑定服务器", exact: true })
      .selectOption(String(required(uiMachine).id));
    await page.getByRole("button", { name: "提交", exact: true }).click();
    await expect(nodeRow).toContainText("Browser machine");
    assert.equal(
      required(
        await one<{ machine_id: number | null }>(
          "SELECT machine_id FROM v2_server WHERE id=4",
        ),
      ).machine_id,
      required(uiMachine).id,
    );
    await page.goto(origin + "/admin/machines");
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "删除", exact: true }).click();
    await page
      .getByRole("dialog", { name: "确认删除服务器？" })
      .getByRole("button", { name: "删除", exact: true })
      .click();
    await expect(row).toHaveCount(0);
    assert.equal(
      required(
        await one<{ machine_id: number | null }>(
          "SELECT machine_id FROM v2_server WHERE id=4",
        ),
      ).machine_id,
      null,
    );
    assert.deepEqual(errors, []);
    console.log(
      "✓ real browser creates/edits/rotates/views/binds/deletes machines against isolated workerd D1",
    );
  }
  console.log("Machine integration passed (isolated D1; no external calls).");
} finally {
  await browser?.close();
  await workerServer?.close();
  await mf.dispose();
  await rm(temporary, { recursive: true, force: true });
}
