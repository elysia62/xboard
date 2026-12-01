import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness, A, now } from "./harness.mjs";
const h = await harness(12);
const { run, one, api, request } = h;
try {
  await run("UPDATE v2_user SET is_admin=1 WHERE id=12");
  await run("UPDATE v2_plan SET capacity_limit=1 WHERE id=2");
  await run(
    "INSERT INTO v2_plan(id,name,group_id,transfer_enable,capacity_limit) VALUES(3,'Competitive',1,1000000,1)",
  );
  await h.grant(2);
  await run("UPDATE v2_user SET u=200,d=300 WHERE id=2");
  const detail = (uid = 2) => api(A + "/user/detail?id=" + uid, 1);
  const change = async (uid = 2, extra = {}) => ({
    id: uid,
    config_version: (await detail(uid)).config_version,
    request_id: randomUUID(),
    note: "Independent administrator entitlement grant",
    plan_id: 2,
    group_id: 2,
    transfer_enable: 2000000,
    expired_at: now() + 60 * 86400,
    speed_limit: 80,
    device_limit: 4,
    reset_traffic_method: "monthly",
    reset_usage: false,
    ...extra,
  });
  await api(A + "/user/detail?id=2", 2, undefined, 403);
  await api(A + "/user/detail?id=2", 0, undefined, 401);
  await api(A + "/user/detail?id=999999", 1, undefined, 404);
  await api(A + "/user/update", 1, { id: 999999, banned: true }, 404);
  const before = await detail();
  for (const key of ["password", "uuid", "token", "token_hash"])
    assert.equal(key in before, false);
  const countBefore = (
    await one("SELECT COUNT(*) AS n FROM user_service_change")
  ).n;
  const grant = await change();
  await Promise.all(
    Array.from({ length: 8 }, () => api(A + "/user/update", 1, grant)),
  );
  let u = await detail();
  assert.equal(u.plan_id, 2);
  assert.equal(u.group_id, 2);
  assert.equal(u.speed_limit, 80);
  assert.equal(u.device_limit, 4);
  assert.equal(u.u, 200);
  assert.equal(u.d, 300);
  assert.equal(u.config_version, before.config_version + 1);
  assert.equal(u.service_generation, before.service_generation + 1);
  assert.equal(
    (await one("SELECT COUNT(*) AS n FROM user_service_change")).n,
    countBefore + 1,
  );
  const history = await api(A + "/user/serviceHistory?id=2", 1);
  assert.equal(history[0].before.plan_id, 1);
  assert.equal(history[0].after.plan_id, 2);
  assert.equal(history[0].before.u, 200);
  assert.equal(history[0].after.d, 300);
  const stored = await one(
    "SELECT *,reset_policy AS reset_traffic_method FROM v2_user WHERE id=2",
  );
  for (const [key, value] of Object.entries(history[0].after))
    assert.equal(stored[key], value, key);
  await api(A + "/user/update", 1, { ...grant, device_limit: 5 }, 409);
  await api(A + "/user/update", 12, grant, 409);
  await api(A + "/user/update", 2, grant, 403);
  await api(A + "/user/update", 1, { ...grant, request_id: randomUUID() }, 409);
  await api(A + "/user/update", 1, await change(3), 409);
  assert.equal((await detail(3)).plan_id, null);
  console.log(
    "✓ Administrator grants enforce authorization, private projections, atomic snapshots, request ownership, idempotency and capacity",
  );

  const same = await change(2, {
    speed_limit: 120,
    expired_at: now() + 90 * 86400,
  });
  const prior = await one("SELECT * FROM v2_user WHERE id=2");
  await run("UPDATE v2_user SET u=u+11,d=d+13 WHERE id=2");
  await api(A + "/user/update", 1, same);
  const kept = await one("SELECT * FROM v2_user WHERE id=2");
  assert.equal(kept.u, prior.u + 11);
  assert.equal(kept.d, prior.d + 13);
  for (const key of [
    "next_reset_at",
    "reset_day",
    "reset_month",
    "traffic_epoch",
  ])
    assert.equal(kept[key], prior[key]);
  const reinit = await change(2, {
    reset_usage: true,
    reset_traffic_method: "first_day_month",
  });
  await api(A + "/user/update", 1, reinit);
  const reset = await one("SELECT * FROM v2_user WHERE id=2"),
    date = new Date(reset.updated_at * 1000);
  assert.equal(
    reset.next_reset_at,
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / 1000,
  );
  assert.equal(reset.u + reset.d, 0);
  assert.equal(reset.traffic_epoch, kept.traffic_epoch + 1);
  await run("UPDATE v2_user SET u=19,d=31 WHERE id=2");
  await api(A + "/user/update", 1, reinit);
  assert.equal((await detail()).u, 19);
  const left = await change(2, { device_limit: 7 }),
    right = { ...left, request_id: randomUUID(), device_limit: 8 };
  const race = await Promise.all([
    request(A + "/user/update", 1, left),
    request(A + "/user/update", 1, right),
  ]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await detail()).config_version, left.config_version + 1);
  await api(A + "/user/update", 1, grant);
  assert.equal(
    (await detail()).config_version,
    left.config_version + 1,
    "Late replay cannot replace newer entitlement",
  );
  console.log(
    "✓ Live traffic survives edits; UTC anchors are preserved, explicit resets happen once and concurrent edits use version checks",
  );

  const contestants = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      change(i + 4, { plan_id: 3, group_id: 1 }),
    ),
  );
  const raced = await Promise.all(
    contestants.map((v) => request(A + "/user/update", 1, v)),
  );
  assert.equal(raced.filter((r) => r.ok).length, 1);
  assert.ok(raced.every((r) => r.ok || r.status === 409));
  assert.equal(
    (await one("SELECT active_count FROM plan_capacity_usage WHERE plan_id=3"))
      .active_count,
    1,
  );
  const revoke = await change(2, {
    plan_id: null,
    group_id: null,
    transfer_enable: 0,
    expired_at: 0,
    speed_limit: 0,
    device_limit: 0,
    reset_traffic_method: "never",
    reset_usage: true,
  });
  await api(A + "/user/update", 1, revoke);
  u = await detail();
  assert.equal(u.plan_id, null);
  assert.equal(u.next_reset_at, null);
  assert.equal(u.transfer_enable, 0);
  assert.equal(u.u, 0);
  assert.equal(
    (await one("SELECT active_count FROM plan_capacity_usage WHERE plan_id=2"))
      .active_count,
    0,
  );
  await api(
    A + "/user/update",
    1,
    await change(10, { expired_at: null, reset_traffic_method: "never" }),
  );
  await api(
    A + "/user/update",
    1,
    await change(10, { expired_at: null, reset_traffic_method: "monthly" }),
    422,
  );
  await api(A + "/user/update", 1, await change(10, { group_id: 99999 }), 422);
  await api(
    A + "/user/update",
    1,
    await change(10, { transfer_enable: Number.MAX_SAFE_INTEGER + 1 }),
    422,
  );
  await api(
    A + "/user/update",
    1,
    await change(10, { expired_at: now() + 3155760010 }),
    422,
  );
  await api(
    A + "/user/update",
    1,
    { ...revoke, request_id: randomUUID(), reset_usage: false },
    422,
  );
  await assert.rejects(
    run(
      "UPDATE user_service_change SET note='tampered' WHERE id=?",
      history[0].id,
    ),
    /immutable_service_change/,
  );
  await assert.rejects(
    run("DELETE FROM user_service_change WHERE id=?", history[0].id),
    /immutable_service_change/,
  );
  const candidate = await change(11, { plan_id: 1 });
  await run(
    "CREATE TRIGGER test_grant_rollback AFTER INSERT ON user_service_change WHEN NEW.user_id=11 BEGIN SELECT RAISE(ABORT,'simulated_grant_failure'); END",
  );
  const logs = (await one("SELECT COUNT(*) AS n FROM audit_log")).n;
  await api(A + "/user/update", 1, candidate, 422);
  assert.equal((await detail(11)).plan_id, null);
  assert.equal((await one("SELECT COUNT(*) AS n FROM audit_log")).n, logs);
  await run("DROP TRIGGER test_grant_rollback");
  await api(A + "/user/update", 1, candidate);
  assert.deepEqual(
    (await h.db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  console.log(
    "✓ Competing grants cannot overfill a plan; revocation frees membership, invalid inputs are rejected and failed writes roll back entitlement/history/audit together",
  );
} finally {
  await h.dispose();
}
