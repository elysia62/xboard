import { required } from "./test-types.ts";
import type { SqlValue, SqlRow, ApiEnvelope } from "./test-types.ts";
import type { SubscribeInfo } from "@xboard/api-client";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { installSchema } from "./sql.ts";
import { seedSite } from "./site-fixture.ts";
import {
  initSync,
  hash_password,
} from "../packages/wasm/generated/xboard_wasm.js";

initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const password = randomBytes(24).toString("base64url");
const passwordHash = hash_password(password, randomBytes(16));
const temporary = await mkdtemp(join(tmpdir(), "xboard-workflows-"));
const build = fileURLToPath(new URL("../build/worker/", import.meta.url));
const files = (await readdir(build)).filter((n) => /\.(js|mjs|wasm)$/.test(n));
const entry = files.find((n) => /^index\.(?:m?js)$/.test(n));
assert.ok(entry, "Run bun run check:bundle first");
const tokens = Array.from({ length: 7 }, () => randomBytes(32).toString("hex"));
const nodeToken = randomBytes(32).toString("hex");
const digest = (v: string) => createHash("sha256").update(v).digest("hex");
const now = () => Math.floor(Date.now() / 1000);
const U = "/api/v1/user",
  A = "/api/v2/admin";
const mf = new Miniflare({
  modulesRoot: build,
  modules: files
    .map((n) => ({
      type: n.endsWith(".wasm")
        ? ("CompiledWasm" as const)
        : ("ESModule" as const),
      path: join(build, n),
    }))
    .sort(
      (a, b) =>
        +(b.path === join(build, entry)) - +(a.path === join(build, entry)),
    ),
  compatibilityDate: "2026-11-17",
  d1Databases: ["DB"],
  kvNamespaces: ["CACHE"],
  d1Persist: temporary,
  bindings: {
    ENVIRONMENT: "development",
    NODE_TOKEN: nodeToken,
  },
  outboundService: () => {
    throw new Error("Workflow tests prohibit external requests");
  },
});
async function request(
  path: string,
  uid = 2,
  data?: unknown,
  extra: Record<string, string> = {},
) {
  return mf.dispatchFetch("https://api.test" + path, {
    method: data === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      ...(uid ? { authorization: "Bearer " + tokens[uid - 1] } : {}),
      ...extra,
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
}
async function api<T = unknown>(
  path: string,
  uid = 2,
  data?: unknown,
  expected = 200,
  extra: Record<string, string> = {},
): Promise<T> {
  const response = await request(path, uid, data, extra);
  const body = (await response.json()) as ApiEnvelope<T>;
  assert.equal(response.status, expected, path + ": " + JSON.stringify(body));
  if (!response.ok) {
    assert.ok(body.error);
    assert.equal(body.error.request_id, response.headers.get("x-request-id"));
    assert.equal(typeof body.error.code, "string");
  }
  return body.data;
}
try {
  const d = await mf.getD1Database("DB");
  const run = (sql: string, ...args: SqlValue[]) =>
    d
      .prepare(sql)
      .bind(...args)
      .run();
  const first = <T = SqlRow>(sql: string, ...args: SqlValue[]) =>
    d
      .prepare(sql)
      .bind(...args)
      .first<T>();
  await installSchema(d);
  await run(
    "INSERT INTO v2_server_group(id,name) VALUES(1,'Member'),(2,'Other')",
  );
  await run(
    "INSERT INTO v2_plan(id,group_id,name,transfer_enable,renew) VALUES(1,1,'Assigned',1000000,1),(2,1,'Other',1000000,1),(3,1,'Retired',1000000,0)",
  );
  for (let id = 1; id <= tokens.length; id++) {
    await run(
      "INSERT INTO v2_user(id,email,password,uuid,token,is_admin,plan_id,group_id,transfer_enable,device_limit,expired_at) VALUES(?,?,?,?,?,?,?,1,1000000,3,?)",
      id,
      `workflow${id}@example.test`,
      passwordHash,
      randomUUID(),
      randomBytes(32).toString("hex"),
      +(id === 1),
      id === 3 ? null : 1,
      now() + 86400,
    );
    await run(
      "INSERT INTO sessions(token_hash,user_id,user_agent,created_at,expires_at) VALUES(?,?,?,unixepoch(),unixepoch()+3600)",
      digest(required(tokens[id - 1])),
      id,
      "workflow fixture",
    );
  }
  await seedSite(d);

  for (let i = 0; i < 25; i++)
    await run(
      "INSERT INTO sessions(token_hash,user_id,user_agent,created_at,expires_at) VALUES(?,4,'Older session',unixepoch()-?,unixepoch()+3600)",
      digest(randomBytes(32).toString("hex")),
      100 + i,
    );
  const login = await api<{ auth_data: string; is_admin: boolean }>(
    "/api/v1/passport/auth/login",
    0,
    {
      email: "workflow4@example.test",
      password,
    },
  );
  tokens[3] = login.auth_data;
  const active = await api<import("@xboard/api-client").Session[]>(
    U + "/getActiveSession",
    4,
  );
  assert.equal(active.length, 20);
  assert.equal(active.filter((s) => s.current).length, 1);
  assert.equal(required(active[0]).id, digest(login.auth_data));
  const priorUser = await first<{ n: number }>(
    "SELECT COUNT(*) AS n FROM sessions WHERE user_id=2",
  );
  await api(U + "/removeOtherSessions", 4, {}, 404);
  await api(U + "/removeActiveSession", 4, { id: digest(required(tokens[1])) });
  await api(U + "/removeActiveSession", 4, { id: required(active[1]).id });
  const remaining = await api<import("@xboard/api-client").Session[]>(
    U + "/getActiveSession",
    4,
  );
  assert.equal(remaining.length, 19);
  assert.ok(
    remaining.every((session) => session.id !== required(active[1]).id),
  );
  assert.deepEqual(
    await first<{ n: number }>(
      "SELECT COUNT(*) AS n FROM sessions WHERE user_id=2",
    ),
    priorUser,
  );
  await api(U + "/removeActiveSession", 4, { id: required(active[0]).id });
  await api<import("@xboard/api-client").UserProfile>(
    U + "/info",
    4,
    undefined,
    401,
  );
  console.log(
    "✓ Session list marks the current login; issuance bounds active sessions and revocation remains scoped",
  );

  for (let id = 1; id <= 2; id++)
    await run(
      "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids) VALUES(?,?,'vmess','127.0.0.1',443,443,'[1]')",
      id,
      "Heartbeat " + id,
    );
  const path = (action: string, node = 1) =>
    `/api/v1/server/UniProxy/${action}?node_id=${node}`;
  const nodeHeaders = { authorization: "Bearer " + nodeToken };
  const initial = await request(path("user"), 0, undefined, nodeHeaders);
  assert.equal(initial.status, 200);
  const etag = initial.headers.get("etag");
  assert.ok(
    required(
      await first<{ last_seen_at: number }>(
        "SELECT last_seen_at FROM node_status WHERE node_id=1",
      ),
    ).last_seen_at >=
      now() - 2,
  );
  await run(
    "UPDATE node_status SET last_seen_at=unixepoch()-70 WHERE node_id=1",
  );
  const conditional = await request(path("user"), 0, undefined, {
    ...nodeHeaders,
    "if-none-match": required(etag),
  });
  assert.equal(conditional.status, 304);
  assert.equal(
    (
      await request(path("user"), 0, undefined, {
        ...nodeHeaders,
        "if-none-match": '"old-revision", W/' + etag,
      })
    ).status,
    304,
  );
  const touch = required(
    await first<{ last_seen_at: number }>(
      "SELECT last_seen_at FROM node_status WHERE node_id=1",
    ),
  ).last_seen_at;
  assert.ok(touch >= now() - 2);
  await api(path("config"), 0, undefined, 403, {
    authorization: "Bearer " + randomBytes(32).toString("hex"),
  });
  assert.equal(
    required(
      await first<{ last_seen_at: number }>(
        "SELECT last_seen_at FROM node_status WHERE node_id=1",
      ),
    ).last_seen_at,
    touch,
  );
  await api(
    path("alive"),
    0,
    { 2: ["2001:db8:0:0::1", "2001:db8::1", "192.0.2.1"] },
    200,
    nodeHeaders,
  );
  await api(
    path("alive", 2),
    0,
    { 2: ["192.0.2.1", "192.0.2.2"] },
    200,
    nodeHeaders,
  );
  assert.equal(
    (
      (await (
        await request(path("alivelist"), 0, undefined, nodeHeaders)
      ).json()) as { alive: Record<string, number> }
    ).alive[2],
    3,
  );
  await run("UPDATE v2_server SET enabled=0 WHERE id=2");
  assert.equal(
    (
      (await (
        await request(path("alivelist"), 0, undefined, nodeHeaders)
      ).json()) as { alive: Record<string, number> }
    ).alive[2],
    2,
  );
  assert.equal(
    (
      await api<{ online_servers: number; online_users: number }>(
        A + "/stat/overview",
        1,
      )
    ).online_servers,
    1,
  );
  await run("UPDATE v2_user SET banned=1 WHERE id=2");
  assert.deepEqual(
    (
      (await (
        await request(path("alivelist"), 0, undefined, nodeHeaders)
      ).json()) as { alive: Record<string, number> }
    ).alive,
    {},
  );
  assert.equal(
    (
      await api<{ online_servers: number; online_users: number }>(
        A + "/stat/overview",
        1,
      )
    ).online_users,
    0,
  );
  await api(path("alive"), 0, { 2: ["192.0.2.9"] }, 200, nodeHeaders);
  assert.equal(
    required(
      await first<{ n: number }>(
        "SELECT COUNT(*) AS n FROM online_device WHERE node_id=1",
      ),
    ).n,
    0,
  );
  await run("UPDATE v2_user SET banned=0 WHERE id=2");
  await run("UPDATE v2_server SET enabled=1,group_ids='[2]' WHERE id=2");
  assert.deepEqual(
    (
      (await (
        await request(path("alivelist"), 0, undefined, nodeHeaders)
      ).json()) as { alive: Record<string, number> }
    ).alive,
    {},
  );
  console.log(
    "✓ Idle-node polls and 304 responses refresh heartbeat; disabled, banned and reassigned sources cannot inflate online counts",
  );

  const subscription = new URL(
    (await api<SubscribeInfo>(U + "/getSubscribe", 6)).subscribe_url,
  );
  subscription.searchParams.set("flag", "clash");
  const subPath = subscription.pathname + subscription.search;
  const profile = await request(subPath, 0);
  assert.equal(profile.status, 200);
  const content = await profile.text(),
    profileTag = profile.headers.get("etag");
  assert.equal(profileTag, '"' + digest(content) + '"');
  const kv = await mf.getKVNamespace("CACHE");
  type Cached = { etag: string; output: { content: string } };
  let cached: Cached | undefined;
  for (let attempt = 0; attempt < 30; attempt++) {
    const keys = await kv.list({ prefix: "subscription:" });
    for (const key of keys.keys) {
      const value = (await kv.get(key.name, "json")) as Cached | null;
      if (value?.etag === profileTag) cached = value;
    }
    if (cached) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(cached?.output.content, content);
  await run("UPDATE v2_user SET u=10 WHERE id=6");
  const unchanged = await request(subPath, 0, undefined, {
    "if-none-match": '"old", W/' + profileTag,
  });
  assert.equal(unchanged.status, 304);
  assert.ok(
    required(unchanged.headers.get("subscription-userinfo")).startsWith(
      "upload=10;",
    ),
  );
  assert.equal(await unchanged.text(), "");
  await run("UPDATE v2_user SET banned=1 WHERE id=6");
  await api(subPath, 0, undefined, 403, { "if-none-match": "*" });
  await run("UPDATE v2_user SET banned=0 WHERE id=6");
  await api(U + "/resetSecurity", 6, {});
  await api(subPath, 0, undefined, 403, {
    "if-none-match": required(profileTag),
  });
  console.log(
    "✓ Cached ETags support conditional lists without bypassing fresh traffic, bans or token revocation",
  );

  const notFound = await request("/api/v1/missing", 0);
  const error = (await notFound.json()) as { error: { request_id: string } };
  assert.equal(notFound.status, 404);
  assert.equal(error.error.request_id, notFound.headers.get("x-request-id"));
  assert.equal(notFound.headers.get("referrer-policy"), "no-referrer");
  console.log(
    "Workflow integration checks passed. All data was temporary and every external request was prohibited.",
  );
} finally {
  await mf.dispose();
  await rm(temporary, { recursive: true, force: true });
}
