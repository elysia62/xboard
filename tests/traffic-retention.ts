import { required } from "./test-types.ts";
import type { SqlValue, SqlRow } from "./test-types.ts";
import type { SystemStatus } from "@xboard/api-client";
import assert from "node:assert/strict";
import { A, digest, harness, now } from "./harness.ts";

const h = await harness(3);
const all = async <T = SqlRow>(sql: string, ...values: SqlValue[]) =>
  (
    await h.db
      .prepare(sql)
      .bind(...values)
      .all<T>()
  ).results;
const payload = { traffic: { 2: [3, 5] } };
const report = async (
  id: string,
  { node = 1, version = "v2", data = payload, status = 200 } = {},
) => {
  const path =
    version === "v2" ? "/api/v2/server/report" : "/api/v1/server/UniProxy/push";
  const response = await h.mf.dispatchFetch(
    `https://api.test${path}?node_id=${node}&token=${h.nodeToken}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-report-id": id },
      body: JSON.stringify(version === "v2" ? data : data.traffic),
    },
  );
  assert.equal(response.status, status, await response.text());
};
const accounting = async () => ({
  users: await all<{ id: number; u: number; d: number }>(
    "SELECT id,u,d FROM v2_user ORDER BY id",
  ),
  nodes: await all<{
    node_id: number;
    u: number;
    d: number;
    revision: number;
    reset_at: number | null;
  }>("SELECT * FROM node_traffic ORDER BY node_id"),
  daily: await all<{
    user_id: number;
    node_id: number;
    day: number;
    u: number;
    d: number;
    raw_u: number;
    raw_d: number;
    rate_bps: number;
  }>("SELECT * FROM user_traffic_daily ORDER BY user_id,node_id,day"),
  receipts: await all<{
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
});
const cleanup = async () => {
  await h.run("UPDATE job_state SET next_allowed_at=0 WHERE job='cleanup'");
  return h.api<import("@xboard/api-client").JobRunResult>(
    A + "/system/jobs/run",
    1,
    { job: "cleanup" },
  );
};
try {
  await h.grant(2);
  await h.run(
    "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids,rate_bps) VALUES(1,'One','vmess','one.test',443,443,'[1]',20000),(2,'Two','vmess','two.test',443,443,'[1]',20000)",
  );
  const old = now() - 31 * 86400;
  const ids = Array.from(
    { length: 1025 },
    (_, i) => `old-${String(i).padStart(4, "0")}`,
  );
  const rows = JSON.stringify(ids);
  // Seed already-committed historical reports. Events apply the real accounting
  // trigger; the node aggregate is restored as it would be by a database backup.
  await h.run(
    "INSERT INTO traffic_batch(node_id,batch_id,payload_hash,created_at,ingest_owner) SELECT 1,value,?,?,'original-owner' FROM json_each(?)",
    digest("[[2,3,5]]"),
    old,
    rows,
  );
  await h.run(
    "INSERT INTO node_report_batch(node_id,report_id,payload_hash,created_at,ingest_owner) SELECT 1,value,?,?,'original-owner' FROM json_each(?)",
    digest(JSON.stringify(payload)),
    old,
    rows,
  );
  await h.run(
    "INSERT INTO traffic_event(node_id,batch_id,user_id,raw_u,raw_d,billed_u,billed_d,created_at) SELECT 1,value,2,3,5,6,10,? FROM json_each(?)",
    old,
    rows,
  );
  await h.run("INSERT INTO node_traffic(node_id,u,d) VALUES(1,3075,5125)");
  await report("fresh");
  const before = await accounting();
  const initial = await h.api<SystemStatus>(A + "/system/status", 1);
  assert.deepEqual(initial.backlog.expired_traffic_events, {
    count: 1000,
    capped: true,
  });
  const plan = await all<{ detail: string }>(
    "EXPLAIN QUERY PLAN SELECT id FROM traffic_event WHERE created_at<? ORDER BY created_at,id LIMIT 1000",
    now() - 30 * 86400,
  );
  assert.ok(
    plan.some((row) =>
      /USING COVERING INDEX traffic_event_expiry/.test(row.detail),
    ),
  );
  assert.ok(
    plan.every((row) => !/TEMP B-TREE|SCAN traffic_event/.test(row.detail)),
  );

  // A failure late in cleanup must roll back the earlier temporary-record deletes.
  await h.run(
    "INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES('expired-retention-test',2,0,1)",
  );
  await h.run(
    "CREATE TRIGGER fixture_retention_failure BEFORE DELETE ON traffic_event WHEN OLD.batch_id='old-0001' BEGIN SELECT RAISE(ABORT,'fixture_retention_failure'); END",
  );
  const failed = await cleanup();
  assert.equal(failed.status, "failed");
  assert.equal(failed.error_code, "database_error");
  assert.ok(
    await h.one<{ token_hash: string }>(
      "SELECT token_hash FROM sessions WHERE token_hash='expired-retention-test'",
    ),
  );
  assert.equal(
    required(
      await h.one<{ n: number }>("SELECT COUNT(*) AS n FROM traffic_event"),
    ).n,
    1026,
  );
  assert.deepEqual(await accounting(), before);
  await h.run("DROP TRIGGER fixture_retention_failure");

  const first = await cleanup();
  assert.equal(first.status, "succeeded");
  assert.equal(first.counts.traffic_events_deleted, 1000);
  assert.equal(first.counts.backlog_before, 1000);
  assert.equal(first.counts.backlog_capped_before, 1);
  assert.equal(first.counts.backlog_after, 25);
  assert.equal(
    required(
      await h.one<{ n: number }>("SELECT COUNT(*) AS n FROM traffic_event"),
    ).n,
    26,
  );
  assert.equal(
    await h.one<{ id: number }>(
      "SELECT id FROM traffic_event WHERE batch_id='old-0000'",
    ),
    null,
  );
  assert.ok(
    await h.one<{ id: number }>(
      "SELECT id FROM traffic_event WHERE batch_id='old-1024'",
    ),
  );
  assert.ok(
    await h.one<{ id: number }>(
      "SELECT id FROM traffic_event WHERE batch_id='fresh'",
    ),
  );
  assert.deepEqual(await accounting(), before);

  // Both wire formats must keep their old identity after detail rows disappear.
  await h.run("UPDATE v2_server SET rate_bps=35000 WHERE id=1");
  await Promise.all(Array.from({ length: 6 }, () => report("old-0000")));
  await report("old-0000", { version: "v1" });
  await report("old-1024");
  for (const version of ["v1", "v2"] as const)
    await report("old-0000", {
      version,
      data: { traffic: { 2: [3, 6] } },
      status: 409,
    });
  assert.deepEqual(await accounting(), before);
  assert.equal(
    required(
      await h.one<{ n: number }>("SELECT COUNT(*) AS n FROM traffic_event"),
    ).n,
    26,
  );
  for (const table of ["traffic_batch", "node_report_batch"] as const)
    await assert.rejects(
      h.run(`DELETE FROM ${table} WHERE node_id=1`),
      /immutable_/,
    );

  const second = await cleanup();
  assert.equal(second.counts.traffic_events_deleted, 25);
  assert.equal(second.counts.backlog_after, 0);
  assert.equal(
    required(
      await h.one<{ n: number }>("SELECT COUNT(*) AS n FROM traffic_event"),
    ).n,
    1,
  );
  assert.deepEqual(await accounting(), before);
  assert.equal((await cleanup()).counts.traffic_events_deleted, 0);
  await report("old-1024", { version: "v1" });
  assert.deepEqual(await accounting(), before);

  // A legitimate new report, and the same ID on another node, still account once.
  await report("new-after-cleanup");
  await report("old-0000", { node: 2 });
  assert.deepEqual(
    await h.one<{ u: number; d: number }>(
      "SELECT u,d FROM node_traffic WHERE node_id=1",
    ),
    { u: 3081, d: 5135 },
  );
  assert.deepEqual(
    await h.one<{ u: number; d: number }>(
      "SELECT u,d FROM node_traffic WHERE node_id=2",
    ),
    { u: 3, d: 5 },
  );
  assert.deepEqual(
    await h.one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=2"),
    {
      u: 6173,
      d: 10288,
    },
  );
  // Exercise both sides of the 30-day cutoff with a ten-minute margin so the
  // integration suite does not depend on finishing within the same clock second.
  for (const [id, offset] of [
    ["outside-window", -600],
    ["inside-window", 600],
  ] as const) {
    const timestamp = now() - 30 * 86400 + offset;
    await h.run(
      "INSERT INTO traffic_batch(node_id,batch_id,payload_hash,created_at,ingest_owner) VALUES(1,?,?,?,'original-owner')",
      id,
      digest("[[2,3,5]]"),
      timestamp,
    );
    await h.run(
      "INSERT INTO traffic_event(node_id,batch_id,user_id,raw_u,raw_d,billed_u,billed_d,created_at) VALUES(1,?,2,3,5,11,18,?)",
      id,
      timestamp,
    );
  }
  await h.run("UPDATE node_traffic SET u=u+6,d=d+10 WHERE node_id=1");
  const boundary = await accounting();
  assert.equal((await cleanup()).counts.traffic_events_deleted, 1);
  assert.equal(
    await h.one<{ id: number }>(
      "SELECT id FROM traffic_event WHERE batch_id='outside-window'",
    ),
    null,
  );
  assert.ok(
    await h.one<{ id: number }>(
      "SELECT id FROM traffic_event WHERE batch_id='inside-window'",
    ),
  );
  await report("outside-window", { version: "v1" });
  await report("inside-window", { version: "v1" });
  assert.deepEqual(await accounting(), boundary);
  console.log(
    "Traffic retention: bounded indexed cleanup, rollback, daily totals, permanent identities, concurrent V1/V2 retries and node isolation passed",
  );
} finally {
  await h.dispose();
}
