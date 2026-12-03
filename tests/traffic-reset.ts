import type { ResetSchedule } from "../apps/api/src/lib/reset-calendar.ts";
import { required } from "./test-types.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness } from "./harness.ts";
import { nextScheduledReset } from "../apps/api/src/lib/reset-calendar.ts";

const epoch = (text: string) => Date.parse(text) / 1000;
const schedule = (
  policy: ResetSchedule["reset_policy"],
  previous: string,
  day = 31,
  month = 1,
): ResetSchedule => ({
  reset_policy: policy,
  next_reset_at: epoch(previous),
  reset_day: day,
  reset_month: month,
});
const jan = schedule("monthly", "2024-01-31T10:20:30Z");
assert.equal(
  nextScheduledReset(jan, jan.next_reset_at),
  epoch("2024-02-29T10:20:30Z"),
);
assert.equal(
  nextScheduledReset(
    { ...jan, next_reset_at: epoch("2024-02-29T10:20:30Z") },
    epoch("2024-02-29T10:20:30Z"),
  ),
  epoch("2024-03-31T10:20:30Z"),
);
assert.equal(
  nextScheduledReset(jan, epoch("2034-02-27T23:59:59Z")),
  epoch("2034-02-28T10:20:30Z"),
);
const leap = schedule("yearly", "2024-02-29T12:00:00Z", 29, 2);
assert.equal(
  nextScheduledReset(leap, leap.next_reset_at),
  epoch("2025-02-28T12:00:00Z"),
);
assert.equal(
  nextScheduledReset(
    { ...leap, next_reset_at: epoch("2027-02-28T12:00:00Z") },
    epoch("2027-02-28T12:00:00Z"),
  ),
  epoch("2028-02-29T12:00:00Z"),
);
assert.equal(
  nextScheduledReset(
    schedule("first_day_month", "2024-02-01T00:00:00Z"),
    epoch("2034-12-01T00:00:00Z"),
  ),
  epoch("2035-01-01T00:00:00Z"),
);
assert.equal(
  nextScheduledReset(
    schedule("first_day_year", "2024-01-01T00:00:00Z"),
    epoch("2034-12-31T23:59:59Z"),
  ),
  epoch("2035-01-01T00:00:00Z"),
);
assert.throws(() =>
  nextScheduledReset(
    schedule("never", "2024-01-01T00:00:00Z"),
    epoch("2034-01-01T00:00:00Z"),
  ),
);
console.log(
  "✓ UTC calendar boundaries, original month-end/leap-day anchors, exact boundary and decade catch-up",
);

const h = await harness();
const { run, one, mf } = h;
const adminToken = 1,
  userToken = 2,
  otherToken = 3,
  buyer = 2,
  other = 3;
const api = <T = unknown>(
  path: string,
  uid = adminToken,
  data?: unknown,
  expected = 200,
) => h.api<T>(path, uid, data, expected);
try {
  await h.grant(buyer, { reset_traffic_method: "first_day_month" });
  const before = await one<{
    id: number;
    email: string;
    remarks: string;
    telegram_id: number | null;
    password: string;
    uuid: string;
    token: string;
    plan_id: number | null;
    group_id: number | null;
    transfer_enable: number;
    u: number;
    d: number;
    expired_at: number | null;
    next_reset_at: number | null;
    reset_day: number | null;
    speed_limit: number;
    device_limit: number;
    banned: number;
    is_admin: number;
    config_version: number;
    traffic_epoch: number;
    created_at: number;
    updated_at: number;
    service_started_at: number | null;
    service_generation: number;
    reset_policy: string;
    reset_month: number | null;
    reset_retry_at: number;
    reset_error_code: string | null;
    archived_at: number | null;
  }>("SELECT * FROM v2_user WHERE id=?", buyer);
  await run("UPDATE v2_user SET u=120,d=340 WHERE id=?", buyer);
  await api(
    "/api/v2/admin/user/resetTraffic",
    userToken,
    {
      id: buyer,
      request_id: randomUUID(),
      reason: "Unauthorized reset attempt",
    },
    403,
  );
  const resetRequest = {
    id: buyer,
    request_id: randomUUID(),
    reason: "Private operator reason",
  };
  await Promise.all([
    api("/api/v2/admin/user/resetTraffic", adminToken, resetRequest),
    api("/api/v2/admin/user/resetTraffic", adminToken, resetRequest),
  ]);
  const after = await one<{
    id: number;
    email: string;
    remarks: string;
    telegram_id: number | null;
    password: string;
    uuid: string;
    token: string;
    plan_id: number | null;
    group_id: number | null;
    transfer_enable: number;
    u: number;
    d: number;
    expired_at: number | null;
    next_reset_at: number | null;
    reset_day: number | null;
    speed_limit: number;
    device_limit: number;
    banned: number;
    is_admin: number;
    config_version: number;
    traffic_epoch: number;
    created_at: number;
    updated_at: number;
    service_started_at: number | null;
    service_generation: number;
    reset_policy: string;
    reset_month: number | null;
    reset_retry_at: number;
    reset_error_code: string | null;
    archived_at: number | null;
  }>("SELECT * FROM v2_user WHERE id=?", buyer);
  assert.equal(required(after).u, 0);
  assert.equal(required(after).d, 0);
  assert.equal(
    required(after).traffic_epoch,
    required(before).traffic_epoch + 1,
  );
  for (const key of [
    "expired_at",
    "next_reset_at",
    "reset_day",
    "reset_month",
  ] as const)
    assert.equal(
      required(required(after)[key]),
      required(required(before)[key]),
      key + " stays unchanged",
    );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM audit_log WHERE action='user.reset_traffic' AND target=?",
        String(buyer),
      ),
    ).n,
    1,
  );
  const logs = await api<import("@xboard/api-client").TrafficResetEvent[]>(
    "/api/v1/user/traffic/resetLogs",
    userToken,
  );
  assert.equal(logs.length, 1);
  assert.equal(required(logs[0]).used_upload, 120);
  assert.equal(required(logs[0]).used_download, 340);
  assert.ok(!("note" in required(logs[0])));
  assert.ok(!("actor_id" in required(logs[0])));
  assert.equal(
    (
      await api<import("@xboard/api-client").TrafficResetEvent[]>(
        "/api/v1/user/traffic/resetLogs",
        otherToken,
      )
    ).length,
    0,
  );
  assert.equal(
    required(
      (
        await api<import("@xboard/api-client").AdminTrafficResetEvent[]>(
          `/api/v2/admin/user/resetLogs?id=${buyer}`,
        )
      )[0],
    ).note,
    resetRequest.reason,
  );
  await run("UPDATE v2_user SET u=19 WHERE id=?", buyer);
  await api("/api/v2/admin/user/resetTraffic", adminToken, resetRequest);
  assert.equal(
    required(
      await one<{ u: number }>("SELECT u FROM v2_user WHERE id=?", buyer),
    ).u,
    19,
    "Replay cannot erase fresh traffic",
  );
  await api(
    "/api/v2/admin/user/resetTraffic",
    adminToken,
    { ...resetRequest, reason: "A different request reason" },
    409,
  );
  await api(
    "/api/v2/admin/user/resetTraffic",
    adminToken,
    { ...resetRequest, id: other },
    409,
  );
  await api(
    "/api/v2/admin/user/resetTraffic",
    adminToken,
    { ...resetRequest, request_id: randomUUID(), id: other },
    409,
  );
  await assert.rejects(
    run("DELETE FROM traffic_reset_event WHERE user_id=?", buyer),
    /immutable_reset_event/,
  );
  const now = Math.floor(Date.now() / 1000),
    due = now - 60;
  await run(
    "UPDATE v2_user SET next_reset_at=?,u=456,d=789 WHERE id=?",
    due,
    buyer,
  );
  const worker = await mf.getWorker();
  await Promise.all([
    worker.scheduled({ cron: "*/5 * * * *", scheduledTime: new Date() }),
    worker.scheduled({ cron: "*/5 * * * *", scheduledTime: new Date() }),
  ]);
  const cron = await one<{
    id: number;
    email: string;
    remarks: string;
    telegram_id: number | null;
    password: string;
    uuid: string;
    token: string;
    plan_id: number | null;
    group_id: number | null;
    transfer_enable: number;
    u: number;
    d: number;
    expired_at: number | null;
    next_reset_at: number | null;
    reset_day: number | null;
    speed_limit: number;
    device_limit: number;
    banned: number;
    is_admin: number;
    config_version: number;
    traffic_epoch: number;
    created_at: number;
    updated_at: number;
    service_started_at: number | null;
    service_generation: number;
    reset_policy: string;
    reset_month: number | null;
    reset_retry_at: number;
    reset_error_code: string | null;
    archived_at: number | null;
  }>("SELECT * FROM v2_user WHERE id=?", buyer);
  assert.equal(required(cron).u, 0);
  assert.equal(required(cron).d, 0);
  assert.ok(required(required(cron).next_reset_at) > now);
  assert.equal(required(cron).traffic_epoch, required(after).traffic_epoch + 1);
  const event = (
    await api<import("@xboard/api-client").TrafficResetEvent[]>(
      "/api/v1/user/traffic/resetLogs",
      userToken,
    )
  )[0];
  assert.equal(required(event).source, "cron");
  assert.equal(required(event).used_upload, 456);
  assert.equal(required(event).used_download, 789);
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM traffic_reset_event WHERE user_id=? AND source='cron'",
        buyer,
      ),
    ).n,
    1,
  );
  await run(
    "UPDATE v2_user SET banned=1,next_reset_at=?,u=321 WHERE id=?",
    due,
    buyer,
  );
  await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: new Date() });
  assert.equal(
    required(
      await one<{ u: number }>("SELECT u FROM v2_user WHERE id=?", buyer),
    ).u,
    321,
  );
  console.log(
    "✓ Concurrent Cron resets once, records pre-reset usage, advances UTC schedule and skips banned rights",
  );
  // A corrupt old calendar must not occupy the first batch forever.
  for (let index = 0; index < 20; index++) {
    const id = 100 + index;
    await run(
      "INSERT INTO v2_user(id,email,password,uuid,token) VALUES(?,?,?,?,?)",
      id,
      `corrupt${id}@example.test`,
      "unused",
      randomUUID(),
      randomUUID(),
    );
    await run(
      "UPDATE v2_user SET plan_id=1,group_id=1,expired_at=unixepoch()+86400,next_reset_at=-9000000000000000,reset_policy='monthly',u=99 WHERE id=?",
      id,
    );
  }
  await run(
    "UPDATE v2_user SET banned=0,next_reset_at=?,u=123 WHERE id=?",
    due - 1,
    buyer,
  );
  await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: new Date() });
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM v2_user WHERE reset_error_code='invalid_reset_schedule' AND reset_retry_at>unixepoch()",
      ),
    ).n,
    20,
  );
  assert.equal(
    required(
      await one<{ u: number }>("SELECT u FROM v2_user WHERE id=?", buyer),
    ).u,
    123,
  );
  await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: new Date() });
  assert.equal(
    required(
      await one<{ u: number }>("SELECT u FROM v2_user WHERE id=?", buyer),
    ).u,
    0,
  );
  // A correction is retried after its backoff and clears the diagnostic on success.
  const corrupt = await one<{ id: number }>(
    "SELECT id FROM v2_user WHERE reset_error_code IS NOT NULL LIMIT 1",
  );
  await run(
    "UPDATE v2_user SET next_reset_at=?,reset_retry_at=0 WHERE id=?",
    due,
    required(corrupt).id,
  );
  await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: new Date() });
  assert.equal(
    required(
      await one<{ reset_error_code: string | null }>(
        "SELECT reset_error_code FROM v2_user WHERE id=?",
        required(corrupt).id,
      ),
    ).reset_error_code,
    null,
  );
  await run(
    "UPDATE v2_user SET expired_at=NULL,next_reset_at=?,u=42 WHERE id=?",
    due,
    buyer,
  );
  await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: new Date() });
  assert.equal(
    required(
      await one<{ u: number }>("SELECT u FROM v2_user WHERE id=?", buyer),
    ).u,
    42,
  );
  console.log(
    "✓ Corrupt legacy dates back off without starving later users; correction recovers and unlimited rights never auto-reset",
  );
} finally {
  await mf.dispose();
}
console.log("Traffic policy integration tests passed.");
