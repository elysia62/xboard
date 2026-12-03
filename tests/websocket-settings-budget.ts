import type { WebSocket, Request as MiniflareRequest } from "miniflare";
import { required } from "./test-types.ts";
import type { SqlValue } from "./test-types.ts";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { installSchema } from "./sql.ts";
import { seedSite } from "./site-fixture.ts";

const build = fileURLToPath(new URL("../build/worker/", import.meta.url));
const files = (await readdir(build)).filter((name) =>
  /\.(js|mjs|wasm)$/.test(name),
);
const entry = files.find((name) => /^index\.(m?js)$/.test(name));
assert.ok(entry, "Run bun run build first");
// Observe settings I/O through a test-only service binding. The production
// bundle and actual D1/KV bindings execute unchanged, including socket messages.
const wrapper = `import app from './${entry}';
export default { async fetch(request, env, ctx) {
  const label = request.headers.get('x-test-label');
  const record = (kind) => env.TEST_EVENTS.fetch('https://test.invalid/event', {
    method: 'POST', body: JSON.stringify({ label, kind })
  });
  const CACHE = new Proxy(env.CACHE, { get(target, key) {
    if (key === 'get') return async (...args) => {
      if (args[0].startsWith('settings:')) await record('kv-settings-get');
      return target.get(...args);
    };
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
  }});
  const DB = new Proxy(env.DB, { get(target, key) {
    if (key === 'prepare') return (sql) => {
      const stmt = target.prepare(sql);
      if (sql !== "SELECT value FROM revisions WHERE key='settings'") return stmt;
      const observe = (bound) => new Proxy(bound, { get(inner, operation) {
        if (operation === 'bind') return (...args) => observe(inner.bind(...args));
        if (operation === 'first') return async (...args) => {
          await record('d1-settings-revision');
          return inner.first(...args);
        };
        const value = inner[operation];
        return typeof value === 'function' ? value.bind(inner) : value;
      }});
      return observe(stmt);
    };
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
  }});
  return app.fetch(request, { ...env, DB, CACHE }, ctx);
}};`;
interface AuditEvent {
  label: string;
  kind: "kv-settings-get" | "d1-settings-revision";
}
interface SocketData {
  "auth.success": { node_ids: number[] };
  "sync.config": {
    node_id: number;
    config: { base_config: { push_interval: number; pull_interval: number } };
  };
  "sync.users": { users: { id: number }[] };
  "sync.devices": { users: Record<string, string[]> };
  "sync.nodes": { nodes: { id: number }[] };
  "report.ack": { report_id: string };
  error: { code: number };
  ping: Record<string, never>;
}
type SocketMessage = {
  [E in keyof SocketData]: { event: E; data: SocketData[E] };
}[keyof SocketData];
const events: AuditEvent[] = [],
  sockets: WebSocket[] = [],
  evidence = [];
const token = randomBytes(32).toString("hex");
const mf = new Miniflare({
  modulesRoot: build,
  modules: [
    {
      type: "ESModule",
      path: join(build, "websocket-settings-audit.mjs"),
      contents: wrapper,
    },
    ...files.map((name) => ({
      type: name.endsWith(".wasm")
        ? ("CompiledWasm" as const)
        : ("ESModule" as const),
      path: join(build, name),
    })),
  ],
  compatibilityDate: "2026-11-17",
  d1Databases: ["DB"],
  kvNamespaces: ["CACHE"],
  serviceBindings: {
    TEST_EVENTS: async (request: MiniflareRequest) => {
      events.push((await request.json()) as AuditEvent);
      return new Response(null, { status: 204 });
    },
  },
  bindings: {
    ENVIRONMENT: "development",
  },
  outboundService: () => {
    throw new Error("WebSocket tests prohibit external requests");
  },
});
function queue(ws: WebSocket) {
  const queued: SocketMessage[] = [],
    pending: {
      event: keyof SocketData;
      resolve: (value: SocketMessage) => void;
      timer: ReturnType<typeof setTimeout>;
    }[] = [];
  ws.addEventListener("message", (event) => {
    const value = JSON.parse(event.data as string) as SocketMessage;
    if (value.event === "ping") return;
    const at = pending.findIndex((item) => item.event === value.event);
    if (at < 0) queued.push(value);
    else {
      const waiter = required(pending.splice(at, 1)[0]);
      clearTimeout(waiter.timer);
      waiter.resolve(value);
    }
  });
  return async <E extends keyof SocketData>(
    event: E,
  ): Promise<Extract<SocketMessage, { event: E }>> => {
    const at = queued.findIndex((value) => value.event === event);
    const value =
      at >= 0
        ? required(queued.splice(at, 1)[0])
        : await new Promise<SocketMessage>((resolve, reject) => {
            const waiter = {
              event,
              resolve,
              timer: setTimeout(() => {
                pending.splice(pending.indexOf(waiter), 1);
                reject(
                  new Error("Missing " + event + ": " + JSON.stringify(queued)),
                );
              }, 10000),
            };
            pending.push(waiter);
          });
    assert.equal(value.event, event);
    return value as Extract<SocketMessage, { event: E }>;
  };
}
function cost(label: string) {
  const own = events.filter((event) => event.label === label);
  return {
    kv_settings_reads: own.filter((event) => event.kind === "kv-settings-get")
      .length,
    d1_settings_revision_queries: own.filter(
      (event) => event.kind === "d1-settings-revision",
    ).length,
  };
}
const expected = (n: number) => ({
  kv_settings_reads: n,
  d1_settings_revision_queries: n,
});
async function connect(label: string) {
  const response = await mf.dispatchFetch(
    `https://api.test/api/v2/server/ws?machine_id=1&token=${token}`,
    {
      headers: { Upgrade: "websocket", "x-test-label": label },
    },
  );
  assert.equal(
    response.status,
    101,
    response.status === 101 ? "" : await response.text(),
  );
  const ws = required(response.webSocket),
    next = queue(ws);
  sockets.push(ws);
  required(ws).accept();
  return { ws, next };
}
try {
  const db = await mf.getD1Database("DB");
  await installSchema(db);
  await seedSite(db);
  const run = (sql: string, ...values: SqlValue[]) =>
    db
      .prepare(sql)
      .bind(...values)
      .run();
  await run("INSERT INTO v2_server_group(id,name) VALUES(1,'Settings-budget')");
  await run(
    "INSERT INTO v2_server_machine(id,name,token_hash) VALUES(1,'Settings machine',?)",
    createHash("sha256").update(token).digest("hex"),
  );
  await run(
    `INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids,machine_id)
    SELECT value,'Node '||value,'vless','node.example.test',443,443,'[1]',1 FROM json_each(?)`,
    JSON.stringify(Array.from({ length: 32 }, (_, i) => i + 1)),
  );
  await run("UPDATE v2_server SET enabled=0 WHERE id>2");
  const first = await connect("two-nodes");
  assert.deepEqual((await first.next("auth.success")).data.node_ids, [1, 2]);
  for (let i = 0; i < 2; i++) {
    const config = await first.next("sync.config");
    assert.deepEqual(config.data.config.base_config, {
      push_interval: 120,
      pull_interval: 120,
    });
    await first.next("sync.users");
    await first.next("sync.devices");
  }
  assert.deepEqual(cost("two-nodes"), expected(1));
  evidence.push({
    case: "two-node-initial-sync",
    nodes: 2,
    ...cost("two-nodes"),
  });

  // A subsequent message must observe a new settings revision, using one fresh
  // snapshot for all nodes rather than keeping a per-connection settings cache.
  await run(
    "INSERT INTO v2_settings(key,value) VALUES('server_push_interval','60'),('server_pull_interval','300')",
  );
  first.ws.send(JSON.stringify({ event: "request.sync" }));
  const changed = await Promise.all([
    first.next("sync.config"),
    first.next("sync.config"),
  ]);
  assert.deepEqual(changed.map((value) => value.data.node_id).sort(), [1, 2]);
  for (const value of changed)
    assert.deepEqual(value.data.config.base_config, {
      push_interval: 60,
      pull_interval: 300,
    });
  assert.deepEqual(cost("two-nodes"), expected(2));
  evidence.push({
    case: "changed-settings-next-sync",
    nodes: 2,
    ...cost("two-nodes"),
  });
  first.ws.send(
    JSON.stringify({ event: "request.devices", data: { node_id: 1 } }),
  );
  await first.next("sync.devices");
  first.ws.send(
    JSON.stringify({
      event: "report.traffic",
      report_id: "settings-test",
      data: { node_id: 1, traffic: {} },
    }),
  );
  await first.next("report.ack");
  assert.deepEqual(
    cost("two-nodes"),
    expected(2),
    "Non-config messages recheck authorization without reading settings",
  );
  first.ws.close();
  console.log(
    "✓ One settings read per machine synchronization; the next message observes changes while device/traffic messages avoid unused settings reads",
  );

  await run("UPDATE v2_server SET enabled=1");
  const many = await connect("32-nodes");
  assert.equal((await many.next("auth.success")).data.node_ids.length, 32);
  const allConfigs = [];
  for (let i = 0; i < 32; i++) {
    allConfigs.push((await many.next("sync.config")).data);
    await many.next("sync.users");
    await many.next("sync.devices");
  }
  assert.equal(new Set(allConfigs.map((value) => value.node_id)).size, 32);
  assert.ok(
    allConfigs.every((value) => value.config.base_config.push_interval === 60),
  );
  assert.deepEqual(cost("32-nodes"), expected(1));
  evidence.push({
    case: "32-node-initial-sync",
    nodes: 32,
    ...cost("32-nodes"),
  });
  await run("UPDATE v2_server_machine SET is_active=0 WHERE id=1");
  many.ws.send(JSON.stringify({ event: "request.sync" }));
  assert.equal((await many.next("error")).data.code, 403);
  assert.deepEqual(
    cost("32-nodes"),
    expected(1),
    "Revocation must reject before settings and configuration generation",
  );
  console.log(
    "✓ 32 nodes share one settings snapshot and live machine revocation still prevents synchronization",
  );

  await run("UPDATE v2_server_machine SET is_active=1 WHERE id=1");
  await run("UPDATE v2_server SET machine_id=NULL");
  const empty = await connect("empty-machine");
  assert.deepEqual((await empty.next("auth.success")).data.node_ids, []);
  empty.ws.send(
    JSON.stringify({
      event: "report.traffic",
      report_id: "empty-test",
      data: { node_id: 1, traffic: {} },
    }),
  );
  assert.equal((await empty.next("error")).data.code, 403);
  assert.deepEqual(cost("empty-machine"), expected(0));
  evidence.push({ case: "empty-machine", nodes: 0, ...cost("empty-machine") });
  const out =
    process.env.XBOARD_VERIFICATION_DIR ??
    fileURLToPath(
      new URL("../build/verification-logs/current/", import.meta.url),
    );
  await mkdir(out, { recursive: true });
  await writeFile(
    join(out, "websocket-settings-budget.json"),
    JSON.stringify(
      {
        measured_at: new Date().toISOString(),
        note: "Real compiled Worker, D1/KV and WebSocket; only settings reads counted, not total D1 or CPU.",
        evidence,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    "✓ Empty machines and rejected messages read no settings; test evidence saved",
  );
} finally {
  for (const ws of sockets) {
    try {
      ws.close();
    } catch {}
  }
  await mf.dispose();
}
