import { required } from "./test-types.ts";
import type { SqlValue, SqlRow } from "./test-types.ts";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { installSchema } from "./sql.ts";
import { seedSite } from "./site-fixture.ts";

const build = fileURLToPath(new URL("../build/worker/", import.meta.url));
const files = (await readdir(build)).filter((name) =>
  /\.(js|mjs|wasm)$/.test(name),
);
const entry = files.find((name) => /^index\.(?:m?js)$/.test(name));
assert.ok(entry, "Build the Worker before running node-user snapshot tests");
// Exercise the real release Worker and SQLite. Injection is request-scoped and
// touches only the isolated test database, at real statement boundaries.
const wrapper = `import worker from './${entry}';
export default { async fetch(request, env, ctx) {
  const records = [], originals = new WeakMap();
  const fail = request.headers.get('x-test-users-fail');
  const race = request.headers.get('x-test-users-race');
  const raceSql = JSON.parse(request.headers.get('x-test-users-race-sql') || '[]');
  let raced = false;
  const kind = sql => sql.startsWith('SELECT g.group_id,s.users_json') ? 'read'
    : sql.startsWith('UPDATE node_user_snapshot SET users_json=') ? 'rebuild'
    : sql.startsWith('SELECT u.id,u.uuid,u.speed_limit,u.device_limit FROM v2_user u JOIN server_group_members') ? 'live' : 'other';
  async function inject(point) {
    if (race !== point || raced) return;
    raced = true;
    await env.DB.batch(raceSql.map(({ sql, values = [] }) => env.DB.prepare(sql).bind(...values)));
  }
  async function execute(item, operation) {
    const queryKind = kind(item.sql);
    await inject('before-' + queryKind);
    if (fail === queryKind || (fail === 'read-and-live' && ['read','live'].includes(queryKind))) {
      records.push({ kind: queryKind, failed: true, read: 0, written: 0 });
      throw new Error('Injected node-user ' + queryKind + ' failure');
    }
    const result = await operation();
    records.push({ kind: queryKind, read: result.meta?.rows_read ?? 0, written: result.meta?.rows_written ?? 0 });
    await inject('after-' + queryKind);
    return result;
  }
  function wrap(stmt, sql, values = []) {
    const item = { stmt, sql, values };
    const proxy = {
      bind(...values) { return wrap(stmt.bind(...values), sql, values); },
      all() { return execute(item, () => stmt.all()); },
      run() { return execute(item, () => stmt.run()); },
      async first(column) { const result = await execute(item, () => stmt.all());
        const first = result.results[0] ?? null; return column && first ? first[column] : first; },
      raw(options) { return stmt.raw(options); }
    };
    originals.set(proxy, item);
    return proxy;
  }
  const DB = {
    prepare(sql) { return wrap(env.DB.prepare(sql), sql); },
    async batch(input) { return env.DB.batch(input.map(statement => originals.get(statement).stmt)); },
    exec(...args) { return env.DB.exec(...args); }
  };
  const response = await worker.fetch(request, { ...env, DB }, ctx);
  const result = new Response(response.body, response);
  result.headers.set('x-test-users-statements', JSON.stringify(records));
  result.headers.set('x-test-users-raced', String(raced));
  return result;
} };`;
const token = randomBytes(32).toString("hex");
const mf = new Miniflare({
  modulesRoot: build,
  modules: [
    {
      type: "ESModule",
      path: join(build, "node-users-cache.mjs"),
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
  bindings: { ENVIRONMENT: "development", NODE_TOKEN: token },
  outboundService: () => {
    throw new Error("External requests are forbidden");
  },
});
const now = () => Math.floor(Date.now() / 1000);
interface NodeUser {
  id: number;
  uuid: string;
  speed_limit: number;
  device_limit: number;
}
interface Statement {
  kind: "read" | "rebuild" | "live" | "other";
  read: number;
  written: number;
  failed?: boolean;
}
const evidence = [];
try {
  const db = await mf.getD1Database("DB");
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
  const all = async <T = SqlRow>(sql: string, ...values: SqlValue[]) =>
    (
      await db
        .prepare(sql)
        .bind(...values)
        .all<T>()
    ).results;
  const snapshot = (group = 1) =>
    one<{
      revision: number;
      users_json: string | null;
      built_at: number | null;
    }>(
      "SELECT revision,users_json,built_at FROM node_user_snapshot WHERE group_id=?",
      group,
    );
  const live = (node = 1) =>
    all<{
      id: number;
      uuid: string;
      speed_limit: number;
      device_limit: number;
    }>(
      "SELECT u.id,u.uuid,u.speed_limit,u.device_limit FROM v2_user u JOIN server_group_members g ON g.group_id=u.group_id WHERE g.server_id=? AND u.banned=0 AND (u.expired_at IS NULL OR u.expired_at>?) AND u.plan_id IS NOT NULL AND u.u<u.transfer_enable-u.d ORDER BY u.id LIMIT 5001",
      node,
      now(),
    );
  async function request({
    node = 1,
    status = 200,
    headers = {},
    v1 = false,
  }: {
    node?: number;
    status?: number;
    headers?: Record<string, string>;
    v1?: boolean;
  } = {}) {
    const response = await mf.dispatchFetch(
      `https://api.test${v1 ? "/api/v1/server/UniProxy/user" : "/api/v2/server/user"}?node_id=${node}&token=${token}`,
      { headers },
    );
    const text = await response.text();
    assert.equal(response.status, status, text);
    const statements = JSON.parse(
      required(response.headers.get("x-test-users-statements")),
    ) as Statement[];
    const body = text ? (JSON.parse(text) as { users?: NodeUser[] }) : null;
    if (status === 200) assert.deepEqual(body?.users, await live(node));
    return {
      users: body?.users ?? [],
      statements,
      etag: response.headers.get("etag"),
      raced: response.headers.get("x-test-users-raced") === "true",
    };
  }
  const invalidate = () =>
    run("UPDATE node_user_snapshot SET users_json=NULL,built_at=NULL");
  const ids = (result: Awaited<ReturnType<typeof request>>) =>
    result.users.map((user) => user.id);
  const raceHeaders = (
    point: string,
    sql: string,
    values: SqlValue[] = [],
  ) => ({
    "x-test-users-race": point,
    "x-test-users-race-sql": JSON.stringify([{ sql, values }]),
  });

  await installSchema(db);
  await seedSite(db);
  await run(
    "INSERT INTO v2_server_group(id,name) VALUES(1,'Primary'),(2,'Secondary'),(3,'Empty'),(4,'Large'),(5,'Unused')",
  );
  await run(
    "INSERT INTO v2_plan(id,name,group_id,transfer_enable,reset_policy) VALUES(1,'Assigned',1,1000000,'never'),(2,'Another',2,1000000,'never')",
  );
  await run(`INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids) VALUES
    (1,'Primary','vless','one.example.test',443,443,'[1]'),
    (2,'Shared','vless','two.example.test',443,443,'[1]'),
    (3,'Combined','vless','three.example.test',443,443,'[2,1]'),
    (4,'Empty','vless','four.example.test',443,443,'[3]'),
    (5,'Large','vless','five.example.test',443,443,'[4]'),
    (6,'LargeCombined','vless','six.example.test',443,443,'[1,4]')`);
  const seed = Array.from({ length: 120 }, (_, index) => [
    index + 1,
    randomUUID(),
    randomUUID(),
  ]);
  await run(
    `INSERT INTO v2_user(id,email,password,uuid,token,plan_id,group_id,transfer_enable,device_limit)
    SELECT json_extract(value,'$[0]'),'snapshot'||json_extract(value,'$[0]')||'@example.test','unused',
      json_extract(value,'$[1]'),json_extract(value,'$[2]'),1,1,1000000,3 FROM json_each(?)`,
    JSON.stringify(seed),
  );
  const cold = await request();
  assert.equal(cold.users.length, 120);
  assert.equal(
    cold.statements.filter((row) => row.kind === "rebuild").length,
    1,
  );
  const shared = await request({ node: 2 });
  assert.equal(
    shared.statements.filter((row) => row.kind === "read").length,
    1,
  );
  assert.ok(
    shared.statements.every((row) => !["rebuild", "live"].includes(row.kind)),
  );
  const cacheRead = shared.statements.find((row) => row.kind === "read");
  assert.ok(
    required(cacheRead).read <= 4,
    `Single-group cache unexpectedly read ${required(cacheRead).read} rows`,
  );
  assert.equal(required(cacheRead).written, 0);
  const warm = await request();
  await request({
    status: 304,
    headers: { "if-none-match": required(warm.etag) },
  });
  await request({ v1: true });
  evidence.push({
    scenario: "120 users shared between nodes",
    cold: cold.statements,
    warm: warm.statements,
  });
  console.log(
    "✓ Shared warm snapshots use a constant number of D1 rows; V1/V2 and ETags match live authorization",
  );

  const unchanged = await snapshot();
  await run(
    "UPDATE v2_user SET u=u+10,d=d+20,transfer_enable=transfer_enable+100 WHERE id=1",
  );
  assert.deepEqual(await snapshot(), unchanged);
  await run(
    "UPDATE v2_user SET remarks='changed',config_version=config_version+1 WHERE id=1",
  );
  assert.deepEqual(await snapshot(), unchanged);
  await request();
  for (const [label, sql, values] of [
    ["ban", "UPDATE v2_user SET banned=1 WHERE id=1", []],
    ["unban", "UPDATE v2_user SET banned=0 WHERE id=1", []],
    ["plan removal", "UPDATE v2_user SET plan_id=NULL WHERE id=1", []],
    ["plan grant", "UPDATE v2_user SET plan_id=2 WHERE id=1", []],
    ["UUID", "UPDATE v2_user SET uuid=? WHERE id=1", [randomUUID()]],
    ["speed", "UPDATE v2_user SET speed_limit=42 WHERE id=1", []],
    ["device", "UPDATE v2_user SET device_limit=8 WHERE id=1", []],
    [
      "expiry revoke",
      "UPDATE v2_user SET expired_at=? WHERE id=1",
      [now() - 1],
    ],
    ["expiry grant", "UPDATE v2_user SET expired_at=NULL WHERE id=1", []],
    [
      "quota exhausted",
      "UPDATE v2_user SET d=transfer_enable-u WHERE id=1",
      [],
    ],
    ["quota reset", "UPDATE v2_user SET u=0,d=0 WHERE id=1", []],
    ["quota reduced", "UPDATE v2_user SET transfer_enable=0 WHERE id=1", []],
    [
      "quota increased",
      "UPDATE v2_user SET transfer_enable=1000000 WHERE id=1",
      [],
    ],
  ] as const) {
    const before = await snapshot();
    await run(sql, ...values);
    const invalidated = await snapshot();
    assert.equal(required(invalidated).users_json, null, label);
    assert.equal(
      required(invalidated).revision,
      required(before).revision + 1,
      label,
    );
    await request();
  }
  console.log(
    "✓ Ban, plan, UUID, speed, device, expiry and quota boundaries revoke immediately; ordinary traffic does not invalidate",
  );

  await request({ node: 3 });
  const groupA = await snapshot(1),
    groupB = await snapshot(2);
  await run("UPDATE v2_user SET group_id=2 WHERE id IN(1,3)");
  assert.equal(
    required(await snapshot(1)).revision,
    required(groupA).revision + 2,
  );
  assert.equal(
    required(await snapshot(2)).revision,
    required(groupB).revision + 2,
  );
  assert.equal(required(await snapshot(1)).users_json, null);
  assert.equal(required(await snapshot(2)).users_json, null);
  assert.ok(!ids(await request()).includes(1));
  const combined = await request({ node: 3 });
  assert.equal(combined.users.length, 120);
  assert.deepEqual(
    ids(combined),
    Array.from({ length: 120 }, (_, i) => i + 1),
  );
  const transactionBefore = await all<{
    group_id: number;
    revision: number;
    users_json: string | null;
    built_at: number | null;
  }>("SELECT * FROM node_user_snapshot ORDER BY group_id");
  await assert.rejects(
    db.batch([
      db.prepare("UPDATE v2_user SET group_id=1,banned=1 WHERE id=1"),
      db.prepare("INSERT INTO v2_server_group(id,name) VALUES(1,'Duplicate')"),
    ]),
  );
  assert.deepEqual(
    await all<{
      group_id: number;
      revision: number;
      users_json: string | null;
      built_at: number | null;
    }>("SELECT * FROM node_user_snapshot ORDER BY group_id"),
    transactionBefore,
  );
  assert.equal(
    required(
      await one<{ group_id: number | null; banned: number }>(
        "SELECT group_id,banned FROM v2_user WHERE id=1",
      ),
    ).group_id,
    2,
  );
  await run("UPDATE v2_server SET group_ids='[2]' WHERE id=2");
  assert.deepEqual(ids(await request({ node: 2 })), [1, 3]);
  await run("UPDATE v2_server SET enabled=0 WHERE id=2");
  await request({ node: 2, status: 403 });
  await run("UPDATE v2_server SET enabled=1,deleted_at=unixepoch() WHERE id=2");
  await request({ node: 2, status: 403 });
  console.log(
    "✓ Bulk cross-group moves invalidate both groups atomically, preserve global order, and roll back with failed transactions",
  );

  const expires = now() + 2;
  await run("UPDATE v2_user SET expired_at=? WHERE id=2", expires);
  assert.ok(ids(await request()).includes(2));
  const beforeExpiry = await snapshot();
  await new Promise((resolve) =>
    setTimeout(resolve, Math.max(1, expires * 1000 - Date.now() + 50)),
  );
  assert.ok(!ids(await request()).includes(2));
  assert.deepEqual(await snapshot(), beforeExpiry);
  await run("UPDATE v2_user SET expired_at=NULL WHERE id=2");
  await request();
  assert.deepEqual(ids(await request({ node: 4 })), []);
  assert.equal(required(await snapshot(3)).users_json, "[]");
  await run("DELETE FROM v2_server_group WHERE id=5");
  assert.equal(await snapshot(5), null);
  const beforeDelete = await snapshot();
  await assert.rejects(
    run("DELETE FROM v2_user WHERE id=2"),
    /user_history_protected/,
  );
  assert.deepEqual(await snapshot(), beforeDelete);
  await run(
    "UPDATE v2_user SET banned=1,archived_at=unixepoch(),plan_id=NULL,group_id=NULL,transfer_enable=0,expired_at=0 WHERE id=120",
  );
  assert.equal(required(await snapshot()).users_json, null);
  assert.ok(!ids(await request({ node: 3 })).includes(120));
  console.log(
    "✓ Natural expiry needs no cache write; empty groups, group deletion, archived users and protected deletion retain correct access",
  );

  for (const point of ["before-rebuild", "after-rebuild"] as const) {
    await run("UPDATE v2_user SET banned=0 WHERE id=2");
    await invalidate();
    const result = await request({
      headers: raceHeaders(point, "UPDATE v2_user SET banned=1 WHERE id=2"),
    });
    assert.ok(result.raced);
    assert.ok(!ids(result).includes(2));
    if (point === "after-rebuild")
      assert.ok(result.statements.some((row) => row.kind === "live"));
  }
  await run("UPDATE v2_user SET banned=0,group_id=1 WHERE id=2");
  await invalidate();
  const moved = await request({
    node: 3,
    headers: raceHeaders(
      "after-rebuild",
      "UPDATE v2_user SET group_id=2 WHERE id=2",
    ),
  });
  assert.ok(moved.raced);
  assert.equal(ids(moved).filter((id) => id === 2).length, 1);
  assert.ok(moved.statements.some((row) => row.kind === "live"));
  await invalidate();
  const membership = await request({
    headers: raceHeaders(
      "after-read",
      "UPDATE v2_server SET group_ids='[2]' WHERE id=1",
    ),
  });
  assert.ok(membership.raced);
  assert.deepEqual(ids(membership), [1, 2, 3]);
  await run("UPDATE v2_server SET group_ids='[1]' WHERE id=1");
  await invalidate();
  const concurrent = await Promise.all(
    Array.from({ length: 8 }, () => request({ node: 3 })),
  );
  assert.ok(
    concurrent.every(
      (result) =>
        JSON.stringify(result.users) ===
        JSON.stringify(required(concurrent[0]).users),
    ),
  );
  console.log(
    "✓ Changes on either side of atomic rebuild, membership races and concurrent cold requests never republish old grants",
  );

  for (const fail of ["read", "rebuild"] as const) {
    await invalidate();
    const result = await request({ headers: { "x-test-users-fail": fail } });
    assert.ok(result.statements.some((row) => row.kind === "live"));
  }
  await run(
    "UPDATE node_user_snapshot SET users_json='[{}]',built_at=unixepoch() WHERE group_id=1",
  );
  const malformed = await request();
  assert.ok(malformed.statements.some((row) => row.kind === "live"));
  await run("DELETE FROM node_user_snapshot WHERE group_id=1");
  const missing = await request();
  assert.ok(missing.statements.some((row) => row.kind === "live"));
  await run("INSERT INTO node_user_snapshot(group_id) VALUES(1)");
  await request({
    status: 500,
    headers: { "x-test-users-fail": "read-and-live" },
  });
  console.log(
    "✓ Snapshot read/write/malformed/missing faults use live authorization; a failed live source fails closed",
  );

  const large = Array.from({ length: 5001 }, (_, index) => [
    1001 + index,
    randomUUID(),
    randomUUID(),
  ]);
  await run(
    `INSERT INTO v2_user(id,email,password,uuid,token,plan_id,group_id,transfer_enable)
    SELECT json_extract(value,'$[0]'),'large'||json_extract(value,'$[0]')||'@example.test','unused',
      json_extract(value,'$[1]'),json_extract(value,'$[2]'),1,4,1000000 FROM json_each(?)`,
    JSON.stringify(large),
  );
  const oversized = await request({ node: 5, status: 413 });
  assert.equal(required(await snapshot(4)).users_json, null);
  assert.ok(oversized.statements.some((row) => row.kind === "live"));
  await run("UPDATE v2_user SET banned=1 WHERE id=6001");
  const atLimit = await request({ node: 5 });
  assert.equal(atLimit.users.length, 5000);
  const size = await one<{ bytes: number; users: number }>(
    "SELECT length(CAST(users_json AS BLOB)) AS bytes,json_array_length(users_json) AS users FROM node_user_snapshot WHERE group_id=4",
  );
  assert.equal(required(size).users, 5000);
  assert.ok(required(size).bytes < 1048576);
  await request({ node: 6, status: 413 });
  evidence.push({
    scenario: "5000-user bounded group",
    ...size,
    statements: atLimit.statements,
  });
  console.log(
    "✓ Exactly 5000 users fit a bounded group snapshot; group/global overflow returns 413 without truncated caching",
  );

  const output =
    process.env.XBOARD_VERIFICATION_DIR ??
    fileURLToPath(
      new URL("../build/verification-logs/current/", import.meta.url),
    );
  await mkdir(output, { recursive: true });
  await writeFile(
    join(output, "node-users-cache.json"),
    JSON.stringify(evidence, null, 2) + "\n",
  );
  console.log("✓ Node authorization snapshot regression completed");
} finally {
  await mf.dispose();
}
