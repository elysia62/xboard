import { required } from "./test-types.ts";
import type { SqlValue, SqlRow } from "./test-types.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { A, harness } from "./harness.ts";

const h = await harness(4);
const base = A + "/server/manage";
const all = <T = SqlRow>(sql: string, ...values: SqlValue[]) =>
  h.db
    .prepare(sql)
    .bind(...values)
    .all<T>()
    .then((r) => r.results);
const report = async (
  traffic: unknown,
  id: string = randomUUID(),
  options: {
    status?: number;
    version?: "v1" | "v2";
    fields?: Record<string, unknown>;
  } = {},
) => {
  const { status = 200, version = "v2", fields = {} } = options;
  const path =
    version === "v1" ? "/api/v1/server/UniProxy/push" : "/api/v2/server/report";
  const response = await h.mf.dispatchFetch(
    `https://api.test${path}?node_id=1&token=${h.nodeToken}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-report-id": id },
      body: JSON.stringify(version === "v1" ? traffic : { traffic, ...fields }),
    },
  );
  assert.equal(response.status, status, await response.text());
};
const snapshot = async () =>
  Object.fromEntries(
    await Promise.all(
      [
        "v2_user",
        "traffic_event",
        "traffic_batch",
        "node_report_batch",
        "node_traffic",
        "user_traffic_daily",
        "node_status",
        "online_device",
        "node_online_connection",
        "node_user_snapshot",
      ].map(async (table) => [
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
try {
  await h.grant(2);
  await h.grant(3, { group_id: 2 });
  await h.run(
    "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids,rate_bps) VALUES(1,'Traffic','shadowsocks','ss.example.test',8388,8388,'[1]',15000)",
  );

  // Unknown and other-group counters participate in report identity, but only
  // authorized rows can enter the ledger and physical node raw totals.
  await report({ 2: [101, 201], 3: [900, 900], 999: [800, 800] }, "first");
  assert.deepEqual(
    await h.one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=2"),
    {
      u: 152,
      d: 302,
    },
  );
  assert.deepEqual(
    await h.one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=3"),
    {
      u: 0,
      d: 0,
    },
  );
  assert.deepEqual(
    await h.one<{ u: number; d: number }>(
      "SELECT u,d FROM node_traffic WHERE node_id=1",
    ),
    { u: 101, d: 201 },
  );
  const beforeRetry = await snapshot();
  await report({ 999: [800, 800], 3: [900, 900], 2: [101, 201] }, "first");
  assert.deepEqual(await snapshot(), beforeRetry);
  await report({ 2: [101, 201], 3: [900, 900], 999: [800, 801] }, "first", {
    status: 409,
  });
  assert.deepEqual(await snapshot(), beforeRetry);

  // A later multiplier never changes an already committed report's raw identity.
  await h.run("UPDATE v2_server SET rate_bps=20000 WHERE id=1");
  await report({ 2: [101, 201], 3: [900, 900], 999: [800, 800] }, "first", {
    version: "v1",
  });
  assert.deepEqual(
    await h.one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=2"),
    {
      u: 152,
      d: 302,
    },
  );
  await report({ 2: [10, 20] }, "twice");
  assert.deepEqual(
    await h.one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=2"),
    {
      u: 172,
      d: 342,
    },
  );
  await h.run("UPDATE v2_server SET rate_bps=0 WHERE id=1");
  await report({ 2: [50, 60] }, "free");
  assert.deepEqual(
    await h.one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=2"),
    {
      u: 172,
      d: 342,
    },
  );
  assert.deepEqual(
    await h.one<{ u: number; d: number }>(
      "SELECT u,d FROM node_traffic WHERE node_id=1",
    ),
    { u: 161, d: 281 },
  );
  const beforeZero = await h.one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM traffic_event",
  );
  await report({ 2: [0, 0], 999: [0, 0] }, "zero");
  assert.deepEqual(
    await h.one<{ n: number }>("SELECT COUNT(*) AS n FROM traffic_event"),
    beforeZero,
  );
  await report({ 2: [0, 0] }, "zero", { status: 409 });

  // Daily schedule is evaluated in Rust from server UTC, including zero-rate windows.
  await h.run(
    "UPDATE v2_server SET rate_time_enable=1,rate_time_ranges=? WHERE id=1",
    JSON.stringify([{ start: "00:00", end: "24:00", rate_bps: 12500 }]),
  );
  await report({ 2: [1, 3] }, "scheduled");
  assert.deepEqual(
    await h.one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=2"),
    {
      u: 174,
      d: 346,
    },
  );
  await h.run(
    "UPDATE v2_server SET rate_time_enable=0,rate_time_ranges='[]',rate_bps=10000 WHERE id=1",
  );
  const valid500 = Object.fromEntries(
    Array.from({ length: 500 }, (_, i) => [i + 1, [0, 0]]),
  );
  await report(valid500, "five-hundred");
  const beforeEmpty = await h.one<{ u: number; d: number }>(
    "SELECT u,d FROM v2_user WHERE id=2",
  );
  for (const [id, value] of [
    ["empty-array", []],
    ["null-section", null],
    ["omitted-section", undefined],
  ] as const) {
    await report(value, id);
    assert.deepEqual(
      await h.one<{ u: number; d: number }>(
        "SELECT u,d FROM v2_user WHERE id=2",
      ),
      beforeEmpty,
    );
    assert.equal(
      required(
        await h.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM traffic_batch WHERE batch_id=?",
          id,
        ),
      ).n,
      id === "empty-array" ? 1 : 0,
    );
    assert.equal(
      required(
        await h.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM node_report_batch WHERE report_id=?",
          id,
        ),
      ).n,
      1,
    );
  }
  for (const traffic of [
    true,
    "invalid",
    { 2: [-1, 0] },
    { 2: [0.5, 0] },
    { 2: ["1", 0] },
    { 2: [Number.MAX_SAFE_INTEGER + 1, 0] },
    { 2: [1] },
    { 2: [1, 2, 3] },
    { "02": [1, 2] },
    { 0: [1, 2] },
    { 2147483648: [1, 2] },
    { ...valid500, 501: [0, 0] },
  ] as const) {
    const before = await snapshot();
    await report(traffic, randomUUID(), {
      status: 422,
      fields: { alive: { 2: ["192.0.2.1"] }, online: { 2: 3 } },
    });
    assert.deepEqual(
      await snapshot(),
      before,
      "Invalid report must not claim an ID or change online state",
    );
  }
  const beforeV1 = await snapshot();
  await report(null, "v1-null", { version: "v1", status: 422 });
  await report([], "v1-array", { version: "v1", status: 422 });
  assert.deepEqual(await snapshot(), beforeV1);
  await h.run("UPDATE v2_server SET rate_bps=1000000 WHERE id=1");
  const beforeOverflow = await snapshot();
  await report({ 2: [1, 1], 4: [Number.MAX_SAFE_INTEGER, 0] }, "overflow", {
    status: 422,
  });
  assert.deepEqual(
    await snapshot(),
    beforeOverflow,
    "Later row overflow must leave the entire batch unchanged",
  );
  await h.run("UPDATE v2_server SET rate_bps=10000 WHERE id=1");
  await h.run("UPDATE v2_user SET u=?,d=0 WHERE id=2", Number.MAX_SAFE_INTEGER);
  const beforeCumulative = await snapshot();
  await report({ 2: [1, 0] }, "ledger-overflow", { status: 422 });
  assert.deepEqual(
    await snapshot(),
    beforeCumulative,
    "D1 cumulative overflow rolls back the report receipt and ledger",
  );
  await h.run("UPDATE v2_user SET u=0,d=0 WHERE id=2");

  // Protocol adapters keep the current Xboard wire formats while delegating
  // the same billing rules: form V2 and Tidalab array records.
  const form = await h.mf.dispatchFetch(
    `https://api.test/api/v2/server/report?node_id=1&token=${h.nodeToken}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-report-id": "form",
      },
      body: "traffic[2][0]=3&traffic[2][1]=4",
    },
  );
  assert.equal(form.status, 200, await form.text());
  const tidalab = await h.mf.dispatchFetch(
    `https://api.test/api/v1/server/ShadowsocksTidalab/submit?node_id=1&token=${h.nodeToken}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-report-id": "tidalab" },
      body: JSON.stringify([{ user_id: 2, u: 5, d: 6 }]),
    },
  );
  assert.equal(tidalab.status, 200, await tidalab.text());
  assert.deepEqual(
    await h.one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=2"),
    {
      u: 8,
      d: 10,
    },
  );
  assert.equal(
    (
      await h.api<import("@xboard/api-client").AdminNode[]>(
        base + "/getNodes?all=1",
        1,
      )
    ).length,
    1,
  );
  console.log(
    "Traffic ingestion: exact billing, accepted raw totals, retries, zero rates, limits, atomic failures and external adapters passed",
  );
} finally {
  await h.dispose();
}
