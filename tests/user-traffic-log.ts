import type { AdminNode, UserTrafficLog } from "@xboard/api-client";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { A, U, harness, now } from "./harness.ts";

const h = await harness(3);
try {
  await h.grant(2);
  await h.grant(3);
  const node = async (name: string, rate_bps: number) => {
    await h.api(A + "/server/manage/save", 1, {
      name,
      type: "vless",
      host: "traffic.example.test",
      port: 443,
      server_port: 443,
      group_ids: [1],
      rate_bps,
      protocol_settings: { tls: { enabled: true } },
    });
    const result = (
      await h.api<AdminNode[]>(A + "/server/manage/getNodes?all=1", 1)
    ).find((entry) => entry.name === name);
    assert.ok(result);
    return result;
  };
  const report = async (
    id: number,
    traffic: Record<string, number[]>,
    reportId: string = randomUUID(),
  ) => {
    const r = await h.mf.dispatchFetch(
      `https://api.test/api/v2/server/report?token=${h.nodeToken}&node_id=${id}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-report-id": reportId,
        },
        body: JSON.stringify({ traffic }),
      },
    );
    assert.equal(r.status, 200, await r.text());
    return reportId;
  };
  const paid = await node("Paid", 15000),
    free = await node("Free", 0);
  const batch = await report(paid.id, { 2: [101, 203], 3: [500, 900] });
  await report(paid.id, { 2: [101, 203], 3: [500, 900] }, batch);
  await report(free.id, { 2: [37, 53] });
  // An edited node rate must not reinterpret already recorded traffic.
  await h.run(
    "UPDATE v2_server SET rate_bps=20000,revision=revision+1 WHERE id=?",
    paid.id,
  );
  await report(paid.id, { 2: [13, 17] });
  const day = Math.floor(now() / 86400) * 86400;
  const rows = await h.api<UserTrafficLog[]>(U + "/stat/getTrafficLog", 2);
  assert.deepEqual(rows, [
    { record_at: day, server_rate: 0, raw_u: 37, raw_d: 53, u: 0, d: 0 },
    {
      record_at: day,
      server_rate: 1.5,
      raw_u: 101,
      raw_d: 203,
      // Billing rounds each direction to the nearest byte (half up).
      u: 152,
      d: 305,
    },
    { record_at: day, server_rate: 2, raw_u: 13, raw_d: 17, u: 26, d: 34 },
  ]);
  const daily = await h.db
    .prepare(
      "SELECT * FROM user_traffic_daily WHERE user_id=2 AND node_id=? ORDER BY rate_bps",
    )
    .bind(paid.id)
    .all();
  assert.equal(
    daily.results.length,
    2,
    "The same node/day retains separate historical multipliers",
  );
  for (const offset of [-30, -29, 1] as const)
    await h.run(
      "INSERT INTO user_traffic_daily(user_id,node_id,day,raw_u,raw_d,u,d) VALUES(?,?,?,?,?,?,?)",
      2,
      paid.id,
      day + offset * 86400,
      1,
      2,
      1,
      2,
    );
  const recent = await h.api<UserTrafficLog[]>(U + "/stat/getTrafficLog", 2);
  assert.equal(recent.length, 4);
  assert.equal(recent.at(-1)!.record_at, day - 29 * 86400);
  assert.deepEqual(
    (await h.api<UserTrafficLog[]>(U + "/stat/getTrafficLog", 3)).map(
      ({ raw_u, raw_d }: { raw_u: number; raw_d: number }) => [raw_u, raw_d],
    ),
    [[500, 900]],
  );
  const plan = await h.db
    .prepare(
      `EXPLAIN QUERY PLAN SELECT day,rate_bps,SUM(raw_u),SUM(raw_d),SUM(u),SUM(d)
       FROM user_traffic_daily WHERE user_id=? AND day>=? AND day<?
       GROUP BY day,rate_bps ORDER BY day DESC,rate_bps`,
    )
    .bind(2, day - 29 * 86400, day + 86400)
    .all();
  const steps = plan.results.map(({ detail }) => detail).join("\n");
  assert.match(
    steps,
    /SEARCH user_traffic_daily .*user_id=\? AND day>\? AND day<\?/,
  );
  assert.doesNotMatch(steps, /TEMP B-TREE/);
  await h.api<UserTrafficLog[]>(U + "/stat/getTrafficLog", 0, undefined, 401);
  console.log(
    "Traffic log: historical rates, raw/free usage, idempotency, 30-day bounds and account isolation passed.",
  );
} finally {
  await h.mf.dispose();
}
