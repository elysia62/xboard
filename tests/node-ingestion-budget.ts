import type { D1StatementMetrics } from "./test-types.ts";
import type { AuditRequestOptions } from "./d1-audit-harness.ts";
import { required } from "./test-types.ts";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { d1AuditHarness } from "./d1-audit-harness.ts";

const h = await d1AuditHarness();
const { run, one, all, request } = h;
const output =
  process.env.XBOARD_VERIFICATION_DIR ??
  fileURLToPath(
    new URL("../build/verification-logs/current/", import.meta.url),
  );
const status = {
  cpu: 12,
  mem: { total: 1024, used: 10 },
  swap: { total: 0, used: 0 },
  disk: { total: 2048, used: 20 },
};
const report = (data?: unknown, options: AuditRequestOptions = {}) =>
  request("/api/v2/server/report", { data, id: randomUUID(), ...options });
const ip = (id: number) => `198.51.${Math.floor(id / 250)}.${(id % 250) + 1}`;
function payload(count: number) {
  return {
    traffic: Object.fromEntries(
      Array.from({ length: count }, (_, index) => [index + 1, [10, 20]]),
    ),
    alive: Object.fromEntries(
      Array.from({ length: count }, (_, index) => [index + 1, [ip(index + 1)]]),
    ),
    online: Object.fromEntries(
      Array.from({ length: count }, (_, index) => [index + 1, 2]),
    ),
    status,
    metrics: { uptime: 100 },
  };
}
async function snapshot() {
  const tables = [
    "v2_user",
    "traffic_event",
    "node_traffic",
    "traffic_batch",
    "node_report_batch",
    "user_traffic_daily",
    "online_device",
    "node_online_connection",
    "node_status",
    "node_user_snapshot",
  ];
  return Object.fromEntries(
    await Promise.all(
      tables.map(async (table) => [
        table,
        await all(
          `SELECT * FROM ${table} ORDER BY ${
            table === "traffic_batch"
              ? "node_id,batch_id"
              : table === "node_report_batch"
                ? "node_id,report_id"
                : table === "node_online_connection"
                  ? "node_id,user_id"
                  : "rowid"
          }`,
        ),
      ]),
    ),
  );
}
async function online(node = 1) {
  return {
    alive: await all<{
      rowid: number;
      user_id: number;
      ip: string;
      seen_at: number;
    }>(
      "SELECT rowid,user_id,ip,seen_at FROM online_device WHERE node_id=? ORDER BY user_id,ip",
      node,
    ),
    connections: await all<{
      user_id: number;
      connections: number;
      seen_at: number;
    }>(
      "SELECT c.user_id,c.connections,n.online_updated_at AS seen_at FROM node_online_connection c JOIN node_status n ON n.node_id=c.node_id WHERE c.node_id=? ORDER BY c.user_id",
      node,
    ),
  };
}
const records: {
  users: number;
  active: number;
  kind: string;
  read: number;
  written: number;
  statements: D1StatementMetrics[];
}[] = [];
try {
  await run(
    "INSERT INTO v2_server_group(id,name) VALUES(1,'Budget'),(2,'Isolated')",
  );
  await run(
    "INSERT INTO v2_plan(id,name,group_id,transfer_enable,renew,reset_policy) VALUES(1,'Assigned',1,9000000000000,1,'never')",
  );
  await run(
    "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids) VALUES(1,'Primary','vless','one.example.test',443,443,'[1]'),(2,'Same group','vless','two.example.test',443,443,'[1]'),(3,'Other group','vless','three.example.test',443,443,'[2]')",
  );
  const users = Array.from({ length: 1000 }, (_, index) => [
    index + 1,
    `budget${index + 1}@example.test`,
    randomUUID(),
    randomBytes(32).toString("hex"),
  ]);
  await run(
    `INSERT INTO v2_user(id,email,password,uuid,token,plan_id,group_id,transfer_enable,expired_at,device_limit)
    SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),'unused-fixture',json_extract(value,'$[2]'),json_extract(value,'$[3]'),1,1,9000000000000,NULL,3 FROM json_each(?)`,
    JSON.stringify(users),
  );

  // Zero traffic remains part of the canonical identity, including unknown users.
  const zero = { traffic: { 1: [0, 0], 9999: [0, 0] } };
  const firstZero = await report(zero, { id: "zero-identity" });
  assert.equal(
    required(
      await one<{ n: number }>("SELECT COUNT(*) AS n FROM traffic_event"),
    ).n,
    0,
  );
  assert.equal(
    required(
      await one<{ n: number }>("SELECT COUNT(*) AS n FROM user_traffic_daily"),
    ).n,
    0,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM traffic_batch WHERE batch_id='zero-identity'",
      ),
    ).n,
    1,
  );
  const afterZero = await snapshot();
  assert.equal((await report(zero, { id: "zero-identity" })).written, 0);
  await report(
    { traffic: { 1: [1, 0], 9999: [0, 0] } },
    { id: "zero-identity", expected: 409 },
  );
  await report(
    { traffic: { 1: [0, 0] } },
    { id: "zero-identity", expected: 409 },
  );
  assert.deepEqual(await snapshot(), afterZero);
  assert.ok(
    firstZero.written > 0,
    "New empty deltas must still claim their report identity",
  );
  await request("/api/v1/server/UniProxy/push", {
    data: { 1: [0, 0], 9999: [0, 0] },
    id: "zero-v1",
  });
  await report(zero, { id: "zero-v1" });
  await report({ traffic: { 1: [0, 1] } }, { id: "zero-v1", expected: 409 });
  assert.equal(
    required(
      await one<{ n: number }>("SELECT COUNT(*) AS n FROM traffic_event"),
    ).n,
    0,
  );
  // Zero-rate billing still records nonzero raw usage and its daily statistics.
  await run("UPDATE v2_server SET rate_bps=0 WHERE id=1");
  await report(
    { traffic: { 1: [0, 0], 2: [5, 7], 9999: [8, 9] } },
    { id: "zero-rate" },
  );
  assert.deepEqual(
    await one<{
      user_id: number;
      raw_u: number;
      raw_d: number;
      billed_u: number;
      billed_d: number;
    }>(
      "SELECT user_id,raw_u,raw_d,billed_u,billed_d FROM traffic_event WHERE batch_id='zero-rate'",
    ),
    { user_id: 2, raw_u: 5, raw_d: 7, billed_u: 0, billed_d: 0 },
  );
  await run("UPDATE v2_server SET rate_bps=10000 WHERE id=1");
  console.log(
    "✓ Zero deltas omit events/daily writes while retaining full V1/V2 conflict identity; zero-rate raw usage remains recorded",
  );

  const initial = {
    alive: {
      1: [ip(1), ip(1), "2001:0db8:0:0:0:0:0:1"],
      2: [ip(2)],
      3: [ip(3)],
    },
    online: { 1: 2, 2: 3, 3: 4 },
  };
  await report(initial, { id: "snapshot-initial" });
  const sameNode2 = {
    alive: { 1: [ip(1)], 2: [ip(2)] },
    online: { 1: 20, 2: 30 },
  };
  await report(sameNode2, { node: 2, id: "snapshot-initial" });
  const isolated = await online(2);
  // Keep a rowid marker to prove retained rows are updated, not deleted/reinserted.
  await run(
    "UPDATE online_device SET rowid=50000 WHERE node_id=1 AND user_id=1 AND ip=?",
    ip(1),
  );
  await run("UPDATE online_device SET seen_at=unixepoch()-181 WHERE node_id=1");
  await run(
    "UPDATE node_status SET online_updated_at=unixepoch()-181 WHERE node_id=1",
  );
  const changed = {
    alive: { 1: [ip(1), "2001:db8::1"], 4: [ip(4)], 9999: [ip(9)] },
    online: { 1: 11, 4: 44, 9999: 9 },
  };
  const updated = await report(changed, { id: "snapshot-change" });
  assert.equal(
    required(
      updated.statements.filter((s) =>
        s.sql.startsWith("DELETE FROM online_device"),
      )[0],
    ).changes,
    2,
  );
  assert.equal(
    required(
      updated.statements.filter((s) =>
        s.sql.startsWith("DELETE FROM node_online_connection"),
      )[0],
    ).changes,
    2,
  );
  const retained = await online();
  assert.equal(
    required(
      retained.alive.find((row) => row.user_id === 1 && row.ip === ip(1)),
    ).rowid,
    50000,
  );
  assert.deepEqual(
    retained.alive.map(({ user_id, ip }) => [user_id, ip]),
    [
      [1, ip(1)],
      [1, "2001:db8::1"],
      [4, ip(4)],
    ],
  );
  assert.deepEqual(
    retained.connections.map(({ user_id, connections }) => [
      user_id,
      connections,
    ]),
    [
      [1, 11],
      [4, 44],
    ],
  );
  assert.ok(
    [...retained.alive, ...retained.connections].every(
      (row) => row.seen_at > Math.floor(Date.now() / 1000) - 5,
    ),
  );
  assert.deepEqual(
    await online(2),
    isolated,
    "One node's snapshot must not delete another node's rows",
  );
  const stable = await report(changed);
  assert.equal(
    stable.statements
      .filter((s) =>
        /^(INSERT INTO|DELETE FROM) node_online_connection/.test(s.sql),
      )
      .reduce((sum, s) => sum + s.written, 0),
    0,
    "An unchanged full connection snapshot must refresh only the node clock",
  );
  const beforeReplay = await snapshot();
  assert.equal((await report(initial, { id: "snapshot-initial" })).written, 0);
  assert.deepEqual(
    await snapshot(),
    beforeReplay,
    "Old report replay must not overwrite a later snapshot",
  );
  await report({ alive: {}, online: {} });
  assert.deepEqual(await online(), { alive: [], connections: [] });
  assert.deepEqual(await online(2), isolated);
  console.log(
    "✓ Snapshot shrink/expand/empty and canonical IPv6 preserve retained IP rows, avoid unchanged connection writes, refresh 180-second leases and isolate nodes/retries",
  );

  // The eligibility subquery is evaluated after billing in the same transaction.
  await report({
    alive: Object.fromEntries(
      Array.from({ length: 7 }, (_, i) => [i + 1, [ip(i + 1)]]),
    ),
    online: Object.fromEntries(Array.from({ length: 7 }, (_, i) => [i + 1, 1])),
  });
  await run("UPDATE v2_user SET banned=1 WHERE id=1");
  await run("UPDATE v2_user SET expired_at=unixepoch()-1 WHERE id=2");
  await run("UPDATE v2_user SET plan_id=NULL WHERE id=3");
  await run("UPDATE v2_user SET group_id=2 WHERE id=4");
  await run("UPDATE v2_user SET u=transfer_enable WHERE id=5");
  await run("UPDATE v2_user SET transfer_enable=5,u=0,d=0 WHERE id=6");
  const candidates = payload(7);
  candidates.traffic = { 6: [3, 2] };
  await report(candidates, { id: "eligibility-changed" });
  assert.deepEqual(
    (await online()).alive.map((row) => row.user_id),
    [7],
  );
  assert.deepEqual(
    (await online()).connections.map((row) => row.user_id),
    [7],
  );
  const forbidden = await report(
    { traffic: { 7: [1, 1] }, alive: { 7: [ip(7)] }, online: { 7: 1 } },
    { node: 3, id: "outside-group" },
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM traffic_event WHERE node_id=3 AND batch_id='outside-group'",
      ),
    ).n,
    0,
  );
  assert.deepEqual(await online(3), { alive: [], connections: [] });
  assert.ok(
    forbidden.written > 0,
    "Unknown/unowned users do not remove report identity",
  );
  await run("UPDATE v2_user SET group_id=2 WHERE id=7");
  assert.equal(
    (
      await report(
        { traffic: { 7: [1, 1] }, alive: { 7: [ip(7)] }, online: { 7: 1 } },
        { node: 3, id: "outside-group" },
      )
    ).written,
    0,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM traffic_event WHERE node_id=3 AND batch_id='outside-group'",
      ),
    ).n,
    0,
  );
  await run(
    "UPDATE v2_user SET banned=0,expired_at=NULL,plan_id=1,group_id=1,u=0,d=0,transfer_enable=9000000000000",
  );
  console.log(
    "✓ Banned/expired/unassigned/wrong-group/exhausted users disappear, including quota exhausted by the same batch; replay cannot acquire new group permissions",
  );

  await report(payload(3), { id: "rollback-baseline" });
  const beforeFailure = await snapshot();
  await run(
    "CREATE TRIGGER fixture_budget_failure BEFORE UPDATE ON node_status WHEN NEW.metrics_updated_at IS NOT NULL BEGIN SELECT RAISE(ABORT,'fixture_budget_failure'); END",
  );
  const failedPayload = payload(5);
  await report(failedPayload, { id: "rollback-report", expected: 422 });
  assert.deepEqual(
    await snapshot(),
    beforeFailure,
    "Late D1 failure must roll back deletions, upserts, traffic, receipts and heartbeat",
  );
  await run("DROP TRIGGER fixture_budget_failure");
  await report(failedPayload, { id: "rollback-report" });
  const accepted = await snapshot();
  const duplicate = await Promise.all(
    Array.from({ length: 6 }, () =>
      report(failedPayload, { id: "rollback-report" }),
    ),
  );
  assert.ok(duplicate.every((result) => result.written === 0));
  assert.deepEqual(await snapshot(), accepted);
  console.log(
    "✓ Late transaction failure rolls back every section; the same ID can retry after rollback and concurrent accepted retries write nothing",
  );

  // Reproduce the previous audit's cardinality matrix against the release bundle.
  for (const users of [10, 100, 1000] as const) {
    await run(
      "UPDATE v2_user SET group_id=CASE WHEN id<=? THEN 1 ELSE NULL END",
      users,
    );
    for (const active of [0, 1, 10, 100].filter((count) => count <= users)) {
      const value = payload(active);
      // Warm daily rows and stabilize the online set before measuring steady state.
      await report(value);
      for (const kind of ["traffic", "full", "zero"] as const) {
        const data =
          kind === "full"
            ? value
            : {
                traffic:
                  kind === "traffic"
                    ? value.traffic
                    : Object.fromEntries(
                        Object.keys(value.traffic).map((id) => [id, [0, 0]]),
                      ),
              };
        const measured = await report(data, {
          explain: users === 100 && active === 10 && kind === "full",
        });
        const record = {
          users,
          active,
          kind,
          read: measured.read,
          written: measured.written,
          statements: measured.statements,
        };
        records.push(record);
        console.log(
          `U=${users} A=${active} ${kind}: ${record.read} reads / ${record.written} writes`,
        );
        if (kind === "full") {
          assert.ok(
            measured.statements
              .filter((statement) =>
                /^DELETE FROM (online_device|node_online_connection)/.test(
                  statement.sql,
                ),
              )
              .every((statement) => statement.changes === 0),
            "Retained snapshots must not delete rows",
          );
          assert.ok(
            record.written <= 8 * active + 4,
            "Stable snapshots must avoid delete-and-insert write amplification",
          );
          assert.ok(
            record.read <= 45 * active + 100,
            "Ingestion reads must stay proportional to the report, independent of the group population",
          );
        } else {
          assert.ok(record.read <= 15 * active + 50);
          // The retention index adds one write per accepted detail row.
          assert.ok(record.written <= (kind === "zero" ? 10 : 5 * active + 10));
        }
      }
    }
  }
  for (const kind of ["traffic", "full", "zero"] as const)
    for (const active of [0, 1, 10] as const) {
      const values = records.filter(
        (record) => record.kind === kind && record.active === active,
      );
      assert.equal(
        new Set(values.map((record) => record.read)).size,
        1,
        `Group size must not affect ${kind} A=${active} read cost`,
      );
      assert.equal(new Set(values.map((record) => record.written)).size, 1);
    }
  // A user's concrete scale: 120 assigned users with both partial and full use.
  await run(
    "UPDATE v2_user SET group_id=CASE WHEN id<=120 THEN 1 ELSE NULL END",
  );
  for (const active of [20, 120] as const) {
    const value = payload(active);
    await report(value);
    const measured = await report(value);
    records.push({
      users: 120,
      active,
      kind: "full",
      read: measured.read,
      written: measured.written,
      statements: measured.statements,
    });
    console.log(
      `U=120 A=${active} full: ${measured.read} reads / ${measured.written} writes`,
    );
  }
  for (const [kind, path] of [
    ["config", "/api/v2/server/config"],
    ["user", "/api/v2/server/user"],
  ] as const) {
    await request(path); // Warm settings KV independently of D1 authorization.
    const measured = await request(path);
    const unchanged = await request(path, {
      expected: 304,
      headers: { "if-none-match": required(measured.headers.get("etag")) },
    });
    assert.equal(
      unchanged.read,
      measured.read,
      "304 still rechecks live authorization and complete payload",
    );
    records.push({
      users: 120,
      active: 120,
      kind,
      read: measured.read,
      written: measured.written,
      statements: measured.statements,
    });
    console.log(
      `U=120 ${kind}: ${measured.read} reads / ${measured.written} writes; 304 has equal D1 reads`,
    );
  }
  await run("UPDATE v2_user SET group_id=1");
  // Changing every IP must not trigger a tuple-NOT-IN quadratic fallback.
  for (const size of [10, 100, 1000] as const) {
    const before = Object.fromEntries(
      Array.from({ length: size }, (_, index) => [index + 1, [ip(index + 1)]]),
    );
    const after = Object.fromEntries(
      Array.from({ length: size }, (_, index) => [
        index + 1,
        [`203.0.${Math.floor(index / 250)}.${(index % 250) + 1}`],
      ]),
    );
    await report({ alive: before });
    const changed = await report({ alive: after });
    assert.ok(
      changed.read <= 30 * size + 50,
      "Changing every IP must remain linear in snapshot size",
    );
    records.push({
      users: 1000,
      active: size,
      kind: "replace-all-ips",
      read: changed.read,
      written: changed.written,
      statements: changed.statements,
    });
    console.log(
      `U=1000 D=${size} replace-all-ips: ${changed.read} reads / ${changed.written} writes`,
    );
  }
  const plans = records.flatMap((record) =>
    record.statements.filter((statement) => statement.plan),
  );
  assert.ok(plans.length > 0);
  for (const statement of plans.filter((statement) =>
    statement.sql.includes("json_each"),
  )) {
    const detail = required(statement.plan)
      .map((step) => step.detail)
      .join("\n");
    assert.match(detail, /SCAN j VIRTUAL TABLE/);
    assert.match(detail, /SEARCH u USING INTEGER PRIMARY KEY/);
    assert.doesNotMatch(detail, /SEARCH u USING .*user_group/);
    assert.match(detail, /server_id=\? AND group_id=\?/);
  }
  await mkdir(output, { recursive: true });
  // Measure the requested deployment scale with actual report and pull handlers.
  // All 120 accounts can access all 30 nodes; "active" counts user/node pairs.
  await run(
    "UPDATE v2_user SET group_id=CASE WHEN id<=120 THEN 1 ELSE NULL END",
  );
  await run("UPDATE v2_server SET group_ids='[1]' WHERE id=3");
  for (let node = 4; node <= 30; node++)
    await run(
      "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids) VALUES(?,?,'vless','budget.example.test',443,443,'[1]')",
      node,
      `Budget ${node}`,
    );
  const deployment = [];
  for (const activePerNode of [0, 4, 120] as const) {
    const full = payload(activePerNode);
    // Current Xboard-Node omits empty traffic and unchanged alive IP sets.
    const data = activePerNode
      ? {
          traffic: full.traffic,
          online: full.online,
          status,
          metrics: full.metrics,
        }
      : { status, metrics: full.metrics };
    // The middle scenario uses 120 distinct accounts distributed across nodes.
    const nodePayload = (node: number) => {
      if (activePerNode !== 4) return data;
      const ids = Array.from(
        { length: 4 },
        (_, index) => (node - 1) * 4 + index + 1,
      );
      return {
        ...data,
        traffic: Object.fromEntries(ids.map((id) => [id, [10, 20]])),
        online: Object.fromEntries(ids.map((id) => [id, 2])),
      };
    };
    for (let node = 1; node <= 30; node++) {
      await report(nodePayload(node), { node });
      await request("/api/v2/server/config", { node });
      await request("/api/v2/server/user", { node });
    }
    const measurements = [];
    for (let node = 1; node <= 30; node++) {
      for (const [kind, result] of [
        ["report", await report(nodePayload(node), { node })],
        ["config", await request("/api/v2/server/config", { node })],
        ["user", await request("/api/v2/server/user", { node })],
      ] as const)
        measurements.push({
          node,
          kind,
          read: result.read,
          written: result.written,
        });
    }
    const measuredRound = {
      nodes: 30,
      users: 120,
      activePairs: 30 * activePerNode,
      measurements,
      read: measurements.reduce((sum, item) => sum + item.read, 0),
      written: measurements.reduce((sum, item) => sum + item.written, 0),
    };
    assert.ok(
      measuredRound.written <=
        (activePerNode ? 30 * (5 * activePerNode + 4) : 60),
      "Report receipts and sampling timestamps must not add redundant table/index writes",
    );
    deployment.push(measuredRound);
  }
  // Prime bounded job history so the sample includes steady-state pruning.
  for (let index = 0; index <= 100; index++) await request("/__test/scheduled");
  const maintenance = await request("/__test/scheduled");
  assert.deepEqual(
    await all<{ job: string; n: number }>(
      "SELECT job,COUNT(*) AS n FROM job_runs GROUP BY job ORDER BY job",
    ),
    [
      { job: "cleanup", n: 100 },
      { job: "traffic_reset", n: 100 },
    ],
  );
  // Include mature deployments: retained details eventually incur real deletes.
  // Fixture creation is excluded; only production cleanup metadata is measured.
  const expiredAt = Math.floor(Date.now() / 1000) - 31 * 86400;
  const expiredIds = JSON.stringify(
    Array.from({ length: 1000 }, (_, i) => `budget-expired-${i}`),
  );
  await run(
    "INSERT INTO traffic_batch(node_id,batch_id,payload_hash,created_at,ingest_owner) SELECT 1,value,'fixture',?,'fixture' FROM json_each(?)",
    expiredAt,
    expiredIds,
  );
  await run(
    "INSERT INTO traffic_event(node_id,batch_id,user_id,raw_u,raw_d,billed_u,billed_d,created_at) SELECT 1,value,1,1,1,1,1,? FROM json_each(?)",
    expiredAt,
    expiredIds,
  );
  const beforeCleanup = await one<{ u: number; d: number }>(
    "SELECT u,d FROM v2_user WHERE id=1",
  );
  const withExpired = await request("/__test/scheduled");
  const cleanup = withExpired.statements.find((s) =>
    s.sql.startsWith("DELETE FROM traffic_event"),
  );
  assert.equal(required(cleanup).changes, 1000);
  assert.deepEqual(
    await one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=1"),
    beforeCleanup,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM traffic_batch WHERE batch_id LIKE 'budget-expired-%'",
      ),
    ).n,
    1000,
    "Detail cleanup must preserve permanent replay protection",
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM traffic_event WHERE created_at<?",
        expiredAt + 1,
      ),
    ).n,
    0,
  );
  // Isolate one daily connect/disconnect cycle from the warmed report matrix.
  // These fixture resets are outside the measured production requests.
  await run("DELETE FROM online_device");
  await run("DELETE FROM node_online_connection");
  await run("DELETE FROM user_traffic_daily");
  const dailyLifecycle: Record<
    "first" | "stable" | "leave",
    { node: number; read: number; written: number }[]
  > = { first: [], stable: [], leave: [] };
  for (const phase of ["first", "stable", "leave"] as const) {
    for (let node = 1; node <= 30; node++) {
      const ids = Array.from({ length: 4 }, (_, i) => (node - 1) * 4 + i + 1);
      const leaving = phase === "leave";
      const data = {
        status,
        metrics: { uptime: 100 },
        online: leaving ? {} : Object.fromEntries(ids.map((id) => [id, 2])),
        ...(leaving
          ? {}
          : { traffic: Object.fromEntries(ids.map((id) => [id, [10, 20]])) }),
        ...(phase === "stable"
          ? {}
          : {
              alive: leaving
                ? {}
                : Object.fromEntries(ids.map((id) => [id, [ip(id)]])),
            }),
      };
      const value = await report(data, { node });
      dailyLifecycle[phase].push({
        node,
        read: value.read,
        written: value.written,
      });
    }
  }
  assert.equal(
    required(
      await one<{ n: number }>("SELECT COUNT(*) AS n FROM user_traffic_daily"),
    ).n,
    120,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM node_online_connection",
      ),
    ).n,
    0,
  );
  assert.equal(
    required(
      await one<{ n: number }>("SELECT COUNT(*) AS n FROM online_device"),
    ).n,
    0,
  );
  const subscriptions = [];
  for (const user of await all<{ id: number; token: string }>(
    "SELECT id,token FROM v2_user WHERE id<=120 ORDER BY id",
  )) {
    const response = await h.mf.dispatchFetch(
      "https://api.test/api/v1/client/subscribe?" +
        new URLSearchParams({ token: user.token, flag: "clash" }),
    );
    const text = await response.text();
    assert.equal(response.status, 200, text);
    assert.equal(
      (JSON.parse(text) as { proxies: unknown[] }).proxies.length,
      30,
    );
    const statements = JSON.parse(
      required(response.headers.get("x-test-d1")),
    ) as D1StatementMetrics[];
    subscriptions.push({
      user: user.id,
      read: statements.reduce((sum, s) => sum + s.read, 0),
      written: statements.reduce((sum, s) => sum + s.written, 0),
    });
  }
  await writeFile(
    join(output, "thirty-node-budget.json"),
    JSON.stringify(
      {
        measuredAt: new Date().toISOString(),
        note: "Local real Worker/D1 metadata. Each round: V2 report (status + metrics, nonempty traffic/online, unchanged alive omitted as in Xboard-Node 0a29338e), config and users per node. Warm daily rows, shared authorization snapshot and stable connections; exclude IP changes/retries, WebSocket, UI and subscription. Multiply by 720 for a 120-second daily cycle. Cron sample has full history and no expired rows; separate expiredDetails sample measures deletion of 1000 old events, preserving accounting and receipts.",
        rounds: deployment,
        maintenance: {
          read: maintenance.read,
          written: maintenance.written,
          statements: maintenance.statements,
        },
        expiredDetails: {
          events: required(cleanup).changes,
          read: required(cleanup).read,
          written: required(cleanup).written,
          statements: withExpired.statements,
        },
        dailyLifecycle,
        subscriptions,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    "✓ 30-node / 120-account report, pull, steady-state Cron and expired-detail cleanup costs measured",
  );
  await writeFile(
    join(output, "node-ingestion-budget.json"),
    JSON.stringify(
      {
        measuredAt: new Date().toISOString(),
        note: "Local Miniflare real bundle/migrations; D1 row metadata includes triggers/indexes. One node/group, one IP and online row per active user; daily rows warmed. Not a Cloudflare CPU SLA.",
        records,
      },
      null,
      2,
    ) + "\n",
  );
  await writeFile(
    join(output, "node-ingestion-query-plans.json"),
    JSON.stringify(plans, null, 2) + "\n",
  );
  console.log(
    "✓ Group-size-independent report costs and primary-key query plans verified; measurement evidence saved",
  );
} finally {
  await h.dispose();
}
