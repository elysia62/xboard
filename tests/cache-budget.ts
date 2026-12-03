import { required } from "./test-types.ts";
import type { SqlValue, SqlRow, ApiEnvelope } from "./test-types.ts";
import type { AdminNode } from "@xboard/api-client";
import { nodeEditInput } from "./harness.ts";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { installSchema } from "./sql.ts";
import { seedSite } from "./site-fixture.ts";

const build = fileURLToPath(new URL("../build/worker/", import.meta.url));
const files = (await readdir(build)).filter((name) =>
  /\.(js|mjs|wasm)$/.test(name),
);
const entry = files.find((name) => /^index\.(?:m?js)$/.test(name));
assert.ok(entry, "Run bun run build first");
// Wrap the actual production bundle only in this test. The real KV/D1 bindings
// remain in use; request-scoped instrumentation also drains asynchronous puts.
const wrapper = `
import worker from ${JSON.stringify("./" + entry)};
export default {
  async fetch(request, env, ctx) {
    const events = [], pending = [];
    const fail = request.headers.get('x-test-kv-fail');
    const CACHE = new Proxy(env.CACHE, {
      get(target, property) {
        if (property === 'get' || property === 'put') return async (...args) => {
          const event = { op: property, key: args[0], kind: args[0].split(':')[0] };
          if (property === 'put') event.ttl = args[2]?.expirationTtl;
          events.push(event);
          if (fail === property || fail === 'all') {
            event.failed = true;
            throw new Error('Test KV unavailable');
          }
          const result = await target[property](...args);
          if (property === 'get') event.hit = result !== null;
          return result;
        };
        const value = target[property];
        return typeof value === 'function' ? value.bind(target) : value;
      }
    });
    const response = await worker.fetch(request, { ...env, CACHE }, {
      waitUntil(promise) { pending.push(promise); ctx.waitUntil(promise); },
      passThroughOnException() { ctx.passThroughOnException(); }
    });
    await Promise.allSettled(pending);
    const headers = new Headers(response.headers);
    headers.set('x-test-kv-events', JSON.stringify(events));
    return new Response(response.body, { status: response.status, headers });
  }
};`;
const tokens = Array.from({ length: 5 }, () => randomBytes(32).toString("hex"));
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const now = () => Math.floor(Date.now() / 1000);
const A = "/api/v2/admin",
  U = "/api/v1/user";
const mf = new Miniflare({
  modulesRoot: build,
  modules: [
    {
      type: "ESModule",
      path: join(build, "cache-budget-wrapper.mjs"),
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
  bindings: {
    ENVIRONMENT: "development",
  },
  outboundService: () => {
    throw new Error("External requests are forbidden");
  },
});
interface CacheEvent {
  op: "get" | "put";
  key: string;
  kind: string;
  ttl?: number;
  failed?: boolean;
  hit?: boolean;
}
const evidence = [];
try {
  const db = await mf.getD1Database("DB"),
    kv = await mf.getKVNamespace("CACHE");
  const run = (sql: string, ...values: SqlValue[]) =>
    db
      .prepare(sql)
      .bind(...values)
      .run();
  const one = <T = SqlRow>(sql: string, ...values: SqlValue[]) =>
    db
      .prepare(sql)
      .bind(...values)
      .first<T>();
  await installSchema(db);
  await seedSite(db);
  await run(
    "INSERT INTO v2_server_group(id,name) VALUES(1,'Member'),(2,'Other')",
  );
  await run(
    "INSERT INTO v2_plan(id,name,group_id,transfer_enable,renew,reset_policy) VALUES(1,'Assigned',1,1000000,1,'monthly')",
  );
  for (let id = 1; id <= tokens.length; id++) {
    await run(
      "INSERT INTO v2_user(id,email,password,uuid,token,is_admin,plan_id,group_id,transfer_enable,expired_at) VALUES(?,?,?,?,?,?,1,1,1000000,?)",
      id,
      `budget${id}@example.test`,
      "fixture-unused-password",
      randomUUID(),
      randomBytes(32).toString("hex"),
      +(id === 1),
      now() + 86400 * 30,
    );
    await run(
      "INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,unixepoch(),unixepoch()+3600)",
      digest(required(tokens[id - 1])),
      id,
    );
  }
  async function request(
    path: string,
    uid = 0,
    data?: unknown,
    headers: Record<string, string> = {},
  ) {
    const response = await mf.dispatchFetch("https://api.test" + path, {
      method: data === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json",
        ...(uid ? { authorization: "Bearer " + tokens[uid - 1] } : {}),
        ...headers,
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    const events = JSON.parse(
      required(response.headers.get("x-test-kv-events")),
    ) as CacheEvent[];
    for (const event of events.filter((event) => event.op === "put"))
      assert.equal(
        event.ttl,
        86400,
        event.kind + " must retain revisioned data for one day",
      );
    return { response, events, text: await response.text() };
  }
  async function api<T = unknown>(
    path: string,
    uid = 1,
    data?: unknown,
    expected = 200,
  ): Promise<T> {
    const result = await request(path, uid, data);
    assert.equal(result.response.status, expected, path + ": " + result.text);
    return (JSON.parse(result.text) as ApiEnvelope<T>).data;
  }
  const writes = (result: Awaited<ReturnType<typeof request>>, kind?: string) =>
    result.events.filter(
      (event) => event.op === "put" && (!kind || event.kind === kind),
    );
  const reads = (result: Awaited<ReturnType<typeof request>>, kind?: string) =>
    result.events.filter(
      (event) => event.op === "get" && (!kind || event.kind === kind),
    );
  const subscribe = async (
    uid = 2,
    flag = "clash",
    query: Record<string, string> = {},
    headers: Record<string, string> = {},
  ) => {
    const user = await one<{ token: string }>(
      "SELECT token FROM v2_user WHERE id=?",
      uid,
    );
    return request(
      "/api/v1/client/subscribe?" +
        new URLSearchParams({ token: required(user).token, flag, ...query }),
      0,
      undefined,
      headers,
    );
  };
  const expectStatus = (
    result: Awaited<ReturnType<typeof request>>,
    status = 200,
  ) => assert.equal(result.response.status, status, result.text);
  const listNodes = () => api<AdminNode[]>(A + "/server/manage/getNodes?all=1");
  const createNode = async (
    name: string,
    group = 1,
    extra: Record<string, unknown> = {},
  ) => {
    await api(A + "/server/manage/save", 1, {
      name,
      type: "vless",
      host: name.toLowerCase().replaceAll(" ", "-") + ".example.test",
      port: 443,
      server_port: 443,
      group_ids: [group],
      protocol_settings: {
        tls: { enabled: true, server_name: "tls.example.test" },
        transport: { kind: "tcp" },
      },
      ...extra,
    });
    return required((await listNodes()).find((node) => node.name === name));
  };
  const editNode = async (id: number, patch: Record<string, unknown>) => {
    const node = required((await listNodes()).find((node) => node.id === id));
    await api(A + "/server/manage/save", 1, {
      ...nodeEditInput(node),
      request_id: randomUUID(),
      ...patch,
    });
  };
  const parent = await createNode("Budget Root");
  await createNode("Budget Alias", 1, {
    parent_id: parent.id,
    parent_revision: parent.revision,
  });
  await createNode("Other Group", 2);

  let result = await subscribe();
  expectStatus(result);
  assert.equal(writes(result, "subscription").length, 1);
  assert.equal(writes(result, "nodes").length, 1);
  const original = result.text,
    originalEtag = result.response.headers.get("etag");
  const originalKey = required(writes(result, "subscription")[0]).key;
  for (let i = 0; i < 3; i++) {
    result = await subscribe();
    expectStatus(result);
    assert.equal(result.text, original);
    assert.equal(reads(result, "subscription").length, 1);
    assert.equal(reads(result, "nodes").length, 0);
    assert.equal(writes(result).length, 0);
  }
  await run("UPDATE v2_user SET u=123,d=456 WHERE id=2");
  result = await subscribe(
    2,
    "clash",
    { types: "all", filter: " | " },
    { "if-none-match": "W/" + originalEtag },
  );
  expectStatus(result, 304);
  assert.equal(result.text, "");
  assert.match(
    required(result.response.headers.get("subscription-userinfo")),
    /upload=123; download=456;/,
  );
  assert.equal(writes(result).length, 0);
  assert.equal(required(reads(result, "subscription")[0]).key, originalKey);
  const meta = await subscribe(2, "clashmeta");
  expectStatus(meta);
  const metaKey = required(writes(meta, "subscription")[0]).key;
  assert.notEqual(metaKey, originalKey);
  const mihomo = await subscribe(2, "mihomo");
  expectStatus(mihomo);
  assert.equal(required(reads(mihomo, "subscription")[0]).key, metaKey);
  assert.equal(writes(mihomo).length, 0);
  result = await subscribe(3);
  expectStatus(result);
  assert.equal(writes(result, "subscription").length, 1);
  assert.equal(writes(result, "nodes").length, 0);
  assert.notEqual(
    result.text,
    original,
    "Personalized credentials must remain isolated",
  );
  assert.notEqual(required(writes(result, "subscription")[0]).key, originalKey);
  result = await subscribe(2, "sing_box");
  expectStatus(result);
  assert.equal(writes(result, "subscription").length, 1);
  assert.equal(writes(result, "nodes").length, 0);
  assert.notEqual(required(writes(result, "subscription")[0]).key, originalKey);
  console.log(
    "✓ day-long caches reuse shared nodes, isolate user credentials/formats, and preserve fresh usage on authenticated 304 replies",
  );

  for (const query of [
    { filter: "Budget Root" },
    { exclude: "Alias" },
    { types: "vless" },
    ...Array.from({ length: 20 }, (_, i) => ({
      filter: "Budget|unmatched-" + i,
    })),
  ] as const) {
    result = await subscribe(2, "clash", query);
    expectStatus(result);
    assert.equal(reads(result, "subscription").length, 0);
    assert.equal(writes(result).length, 0);
    assert.equal(reads(result, "nodes").length, 1);
  }
  result = await subscribe(2, "clash", { filter: "does-not-exist" });
  expectStatus(result, 422);
  assert.equal(writes(result).length, 0);
  // All existing nodes are VLESS, which Quantumult X cannot express.
  result = await subscribe(2, "quantumult_x");
  expectStatus(result, 422);
  assert.equal(writes(result).length, 0);
  result = await subscribe(2, "quantumult_x");
  expectStatus(result, 422);
  assert.equal(writes(result).length, 0);
  assert.equal(required(reads(result, "subscription")[0]).hit, false);
  result = await request(U + "/server/fetch", 2);
  expectStatus(result);
  assert.equal(writes(result).length, 0);
  assert.equal(reads(result, "nodes").length, 1);
  console.log(
    "✓ arbitrary filter variations and empty/incompatible profiles add no personalized KV writes; browser node listing shares the same projection",
  );

  for (const mutation of [
    ["banned=1", "banned=0"],
    ["expired_at=unixepoch()-1", "expired_at=unixepoch()+2592000"],
    ["u=transfer_enable,d=0", "u=0,d=0"],
    ["plan_id=NULL", "plan_id=1"],
  ] as const) {
    await run("UPDATE v2_user SET " + mutation[0] + " WHERE id=2");
    result = await subscribe(
      2,
      "clash",
      {},
      { "if-none-match": required(originalEtag) },
    );
    expectStatus(result, 403);
    assert.deepEqual(
      result.events,
      [],
      "Authorization must precede every cache access",
    );
    await run("UPDATE v2_user SET " + mutation[1] + " WHERE id=2");
  }
  const beforeRotation = await one<{ token: string; uuid: string }>(
    "SELECT token,uuid FROM v2_user WHERE id=2",
  );
  await api(U + "/resetSecurity", 2, {});
  result = await request(
    "/api/v1/client/subscribe?" +
      new URLSearchParams({
        token: required(beforeRotation).token,
        flag: "clash",
      }),
  );
  expectStatus(result, 403);
  assert.deepEqual(result.events, []);
  result = await subscribe();
  expectStatus(result);
  assert.equal(writes(result, "subscription").length, 1);
  assert.equal(writes(result, "nodes").length, 0);
  assert.ok(!result.text.includes(required(beforeRotation).uuid));
  assert.notEqual(required(writes(result, "subscription")[0]).key, originalKey);
  await run(
    "UPDATE v2_user SET group_id=2,config_version=config_version+1 WHERE id=2",
  );
  result = await subscribe();
  expectStatus(result);
  assert.match(result.text, /Other Group/);
  assert.doesNotMatch(result.text, /Budget Root|Budget Alias/);
  assert.equal(writes(result, "nodes").length, 1);
  await run(
    "UPDATE v2_user SET group_id=1,config_version=config_version+1 WHERE id=2",
  );
  result = await subscribe();
  expectStatus(result);
  assert.match(result.text, /Budget Root/);
  assert.equal(writes(result, "nodes").length, 0);
  console.log(
    "✓ cached/conditional requests still reject bans, expiry, exhausted traffic, missing plans and old tokens; group and credential changes select fresh keys",
  );

  await editNode(parent.id, { enabled: false });
  result = await subscribe();
  expectStatus(result, 422);
  assert.equal(writes(result, "subscription").length, 0);
  assert.equal(writes(result, "nodes").length, 1);
  result = await request(U + "/server/fetch", 2);
  expectStatus(result);
  assert.deepEqual((JSON.parse(result.text) as ApiEnvelope<unknown>).data, []);
  await editNode(parent.id, { enabled: true, name: "Budget Root Updated" });
  result = await subscribe();
  expectStatus(result);
  assert.match(result.text, /Budget Root Updated/);
  assert.match(result.text, /Budget Alias/);
  assert.equal(writes(result, "subscription").length, 1);
  assert.equal(writes(result, "nodes").length, 1);
  const template = await api<import("@xboard/contracts").SubscriptionTemplate>(
    A + "/subscribe/template/save",
    1,
    {
      name: "Cache Budget",
      format: "clash",
      content: {
        "proxy-groups": [
          { name: "PROXY", type: "select", proxies: ["Budget Template"] },
          { name: "Budget Template", type: "select", proxies: ["$nodes"] },
        ],
        rules: ["MATCH,PROXY"],
      },
    },
  );
  await api<import("@xboard/contracts").SubscriptionTemplate>(
    A + "/subscribe/template/activate",
    1,
    {
      id: template.id,
      revision: template.revision,
      enabled: true,
    },
  );
  result = await subscribe();
  expectStatus(result);
  assert.match(result.text, /Budget Template/);
  assert.equal(writes(result, "subscription").length, 1);
  assert.equal(writes(result, "nodes").length, 0);
  const currentTemplate = await api<
    import("@xboard/contracts").SubscriptionTemplate
  >(A + "/subscribe/template/fetch?id=" + template.id);
  await api<import("@xboard/contracts").SubscriptionTemplate>(
    A + "/subscribe/template/save",
    1,
    {
      id: currentTemplate.id,
      revision: currentTemplate.revision,
      name: currentTemplate.name,
      format: currentTemplate.format,
      content: {
        "proxy-groups": [
          { name: "PROXY", type: "select", proxies: ["Changed Template"] },
          { name: "Changed Template", type: "select", proxies: ["$nodes"] },
        ],
        rules: ["MATCH,PROXY"],
      },
    },
  );
  result = await subscribe();
  expectStatus(result);
  assert.match(result.text, /Changed Template/);
  assert.doesNotMatch(result.text, /Budget Template/);
  assert.equal(writes(result, "subscription").length, 1);
  assert.equal(writes(result, "nodes").length, 0);
  console.log(
    "✓ parent disabling/re-enabling and node/template revisions invalidate day-long caches without stale routes or hidden aliases",
  );

  result = await request("/api/v1/guest/comm/config");
  expectStatus(result);
  assert.equal(writes(result, "settings").length, 1);
  const oldSettingsKey = required(writes(result, "settings")[0]).key;
  result = await request("/api/v1/guest/comm/config");
  expectStatus(result);
  assert.equal(writes(result).length, 0);
  await run(
    "UPDATE v2_settings SET value=? WHERE key='site_name'",
    JSON.stringify("Budget Settings Changed"),
  );
  result = await request("/api/v1/guest/comm/config");
  expectStatus(result);
  assert.equal(
    (JSON.parse(result.text) as ApiEnvelope<{ site_name: string }>).data
      .site_name,
    "Budget Settings Changed",
  );
  assert.equal(writes(result, "settings").length, 1);
  assert.notEqual(required(writes(result, "settings")[0]).key, oldSettingsKey);
  const items = await kv.list();
  assert.ok(items.keys.length > 0);
  for (const item of items.keys)
    assert.ok(
      required(required(item).expiration) > now() + 86000,
      "Actual KV storage must receive the one-day expiry",
    );
  for (const failure of ["get", "put", "all"] as const) {
    await run("UPDATE v2_user SET config_version=config_version+1 WHERE id=2");
    result = await subscribe(2, "clash", {}, { "x-test-kv-fail": failure });
    expectStatus(result);
    assert.match(result.text, /Changed Template/);
    assert.ok(result.events.some((event) => event.failed));
    await run("UPDATE v2_settings SET value=value WHERE key='site_name'");
    result = await request("/api/v1/guest/comm/config", 0, undefined, {
      "x-test-kv-fail": failure,
    });
    expectStatus(result);
    assert.equal(
      (JSON.parse(result.text) as ApiEnvelope<{ site_name: string }>).data
        .site_name,
      "Budget Settings Changed",
    );
    assert.ok(result.events.some((event) => event.failed));
  }
  await run("UPDATE v2_user SET banned=1 WHERE id=2");
  result = await subscribe(2, "clash", {}, { "x-test-kv-fail": "all" });
  expectStatus(result, 403);
  assert.deepEqual(result.events, []);
  console.log(
    "✓ settings revisions take effect immediately, real KV entries expire after one day, and read/write outages fall back without bypassing authorization",
  );

  const budgetUsers = Array.from({ length: 100 }, (_, i) => ({
    id: i + 101,
    token: randomBytes(32).toString("hex"),
    uuid: randomUUID(),
  }));
  await db.batch(
    budgetUsers.map((user) =>
      db
        .prepare(
          "INSERT INTO v2_user(id,email,password,uuid,token,plan_id,group_id,transfer_enable,expired_at) VALUES(?,?,'unused',?,?,1,1,1000000,unixepoch()+2592000)",
        )
        .bind(user.id, `daily${user.id}@example.test`, user.uuid, user.token),
    ),
  );
  let totalWrites = 0,
    totalReads = 0;
  for (let refresh = 0; refresh < 4; refresh++) {
    for (const user of budgetUsers) {
      result = await request(
        "/api/v1/client/subscribe?" +
          new URLSearchParams({ token: user.token, flag: "clash" }),
      );
      expectStatus(result);
      totalWrites += writes(result).length;
      totalReads += reads(result).length;
    }
  }
  assert.equal(
    totalWrites,
    100,
    "One default format should produce only one personalized write per user while revisions/TTL remain unchanged",
  );
  assert.equal(
    totalReads,
    500,
    "Each first request also reads the already warm shared node projection",
  );
  evidence.push({
    scenario:
      "100 active users, one format, four requests each within an unexpired revision",
    requests: 400,
    kvReads: totalReads,
    kvWrites: totalWrites,
    sharedNodeCache: "already warm",
    note: "Local operation counts only; not a Cloudflare CPU or concurrency capacity measurement. A cold shared node/config key adds one write each. Changes, expiry and distributed concurrent misses add writes.",
  });
  const output =
    process.env.XBOARD_VERIFICATION_DIR ??
    fileURLToPath(
      new URL("../build/verification-logs/current/", import.meta.url),
    );
  await mkdir(output, { recursive: true });
  await writeFile(
    join(output, "cache-budget-counts.json"),
    JSON.stringify(evidence, null, 2) + "\n",
  );
  console.log(
    "✓ 100 users × four default-format refreshes consume 100 personalized writes and 500 reads with a warm shared projection",
  );
  console.log(
    "Cache budget regression passed against the production Worker bundle.",
  );
} finally {
  await mf.dispose();
}
