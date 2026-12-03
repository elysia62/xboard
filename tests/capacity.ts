import { required } from "./test-types.ts";
import type {
  AdminUserDetail,
  AdminPlan,
  RenewalCodeBatch,
} from "@xboard/api-client";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness, A, U, now } from "./harness.ts";
const h = await harness(16),
  { api, request, run, one } = h;
try {
  await run("UPDATE v2_plan SET capacity_limit=1 WHERE id=2");
  const change = async (uid: number, fields: Record<string, unknown> = {}) => ({
    id: uid,
    config_version: (
      await api<AdminUserDetail>(A + "/user/detail?id=" + uid, 1)
    ).config_version,
    request_id: randomUUID(),
    note: "Capacity fixture administrative grant",
    plan_id: 2,
    group_id: 1,
    transfer_enable: 1000000,
    expired_at: now() + 86400,
    speed_limit: 0,
    device_limit: 0,
    reset_traffic_method: "monthly",
    reset_usage: true,
    ...fields,
  });
  const capacity = () =>
    one<{
      plan_id: number | null;
      capacity_limit: number | null;
      active_count: string | null;
    }>("SELECT * FROM plan_capacity_usage WHERE plan_id=2");
  const catalog = async () =>
    (await api<AdminPlan[]>(A + "/plan/fetch", 1)).find((p) => p.id === 2);
  const generate = async () =>
    api<RenewalCodeBatch>(
      A + "/gift-card/generate-codes",
      1,
      {
        request_id: randomUUID(),
        name: "Capacity renewal",
        plan_id: 2,
        days: 5,
        quantity: 1,
        max_uses: 10,
        per_user_limit: 3,
      },
      201,
    );
  const redeem = async (uid: number, code: string) =>
    request(U + "/gift-card/redeem", uid, {
      code,
      request_id: randomUUID(),
      config_version: (
        await api<AdminUserDetail>(A + "/user/detail?id=" + uid, 1)
      ).config_version,
    });
  const candidates = await Promise.all(
    Array.from({ length: 10 }, (_, i) => change(i + 2)),
  );
  const outcomes = await Promise.all(
    candidates.map((v) => request(A + "/user/update", 1, v)),
  );
  assert.equal(outcomes.filter((r) => r.status === 200).length, 1);
  assert.ok(outcomes.every((r) => r.status === 200 || r.status === 409));
  const winner = required(candidates[outcomes.findIndex((r) => r.ok)]).id;
  const loser = required(candidates.find((v) => v.id !== winner)).id;
  assert.deepEqual(await capacity(), {
    plan_id: 2,
    capacity_limit: 1,
    active_count: 1,
  });
  assert.equal(required(await catalog()).remaining_capacity, 0);
  assert.equal(required(await catalog()).is_full, true);
  assert.deepEqual(await api<AdminPlan[]>("/api/v1/guest/plan/fetch", 0), []);
  assert.deepEqual(await api<AdminPlan[]>(U + "/plan/fetch", loser), []);
  await api<AdminPlan & { current_plan: boolean }>(
    U + "/plan/fetch?id=2",
    loser,
    undefined,
    404,
  );
  assert.equal(
    (
      await api<AdminPlan & { current_plan: boolean }>(
        U + "/plan/fetch?id=2",
        winner,
      )
    ).current_plan,
    true,
  );
  await api<AdminPlan & { current_plan: boolean }>(
    U + "/plan/fetch?id=0",
    winner,
    undefined,
    422,
  );
  console.log(
    "✓ Concurrent administrator assignments serialize against one remaining membership; public and unassigned users cannot browse plan templates",
  );

  // Lowering the limit never revokes an existing membership or forbids extending it.
  await api(A + "/plan/save", 1, {
    id: 2,
    name: "Reduced capacity",
    group_id: 1,
    transfer_enable: 1000000,
    capacity_limit: 0,
    renew: true,
  });
  await api(
    A + "/user/update",
    1,
    await change(winner, { expired_at: now() + 2 * 86400 }),
  );
  const code = required((await generate()).codes[0]).code;
  assert.equal((await redeem(winner, code)).status, 200);
  assert.equal(required(await capacity()).active_count, 1);
  const retry = await change(loser);
  await api(A + "/user/update", 1, retry, 409);
  const expiredChange = await change(loser, { expired_at: now() - 5 });
  await api(A + "/user/update", 1, expiredChange);
  assert.equal(
    (await redeem(loser, code)).status,
    409,
    "Expired membership must acquire capacity again",
  );
  await api(A + "/plan/save", 1, {
    id: 2,
    name: "Paused renewal",
    group_id: 1,
    transfer_enable: 1000000,
    capacity_limit: 1,
    renew: false,
  });
  assert.equal((await redeem(winner, code)).status, 409);
  assert.equal((await redeem(loser, code)).status, 409);
  await api(A + "/user/resetTraffic", 1, {
    id: winner,
    request_id: randomUUID(),
    reason: "Traffic reset does not allocate membership",
  });
  await api(A + "/plan/save", 1, {
    id: 2,
    name: "Renewable",
    group_id: 1,
    transfer_enable: 1000000,
    capacity_limit: 1,
    renew: true,
  });
  console.log(
    "✓ Capacity reduction preserves existing rights and renewals; expired grants recheck limits and plan renew=false blocks renewal without blocking manual traffic reset",
  );

  await run("UPDATE v2_user SET banned=1,u=transfer_enable WHERE id=?", winner);
  assert.equal(
    required(await capacity()).active_count,
    1,
    "Bans and exhaustion do not release rights",
  );
  await api(A + "/user/update", 1, await change(14), 409);
  await run(
    "UPDATE v2_user SET banned=0,expired_at=unixepoch()-1 WHERE id=?",
    winner,
  );
  assert.equal(required(await capacity()).active_count, 0);
  const a = await change(14);
  await change(loser);
  const renewed = await generate(),
    version = (await api<AdminUserDetail>(A + "/user/detail?id=" + loser, 1))
      .config_version;
  const mixed = await Promise.all([
    request(A + "/user/update", 1, a),
    request(U + "/gift-card/redeem", loser, {
      code: required(renewed.codes[0]).code,
      request_id: randomUUID(),
      config_version: version,
    }),
  ]);
  assert.deepEqual(mixed.map((r) => r.status).sort(), [200, 409]);
  assert.equal(required(await capacity()).active_count, 1);
  const member = required(
    await one<{ id: number }>(
      "SELECT id FROM v2_user WHERE plan_id=2 AND expired_at>unixepoch() LIMIT 1",
    ),
  ).id;
  await api(
    A + "/user/update",
    1,
    await change(member, {
      plan_id: 1,
      expired_at: null,
      reset_traffic_method: "never",
    }),
  );
  assert.equal(
    required(await capacity()).active_count,
    0,
    "Moving to another plan releases the old membership",
  );
  await api(A + "/plan/save", 1, {
    id: 2,
    name: "Unlimited",
    group_id: 1,
    transfer_enable: 1000000,
    capacity_limit: null,
    renew: true,
  });
  await api(
    A + "/user/update",
    1,
    await change(15, { expired_at: null, reset_traffic_method: "never" }),
  );
  await api(A + "/user/update", 1, await change(16));
  assert.equal(required(await catalog()).remaining_capacity, null);
  assert.equal(required(await catalog()).is_full, false);
  await run("UPDATE v2_plan SET capacity_limit=1 WHERE id=2");
  assert.equal(required(await catalog()).active_count, 2);
  assert.equal(required(await catalog()).remaining_capacity, 0);
  const revoke = await change(15, {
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
  assert.equal(required(await capacity()).active_count, 1);
  assert.deepEqual(
    (await h.db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  console.log(
    "✓ Expiry and revocation release capacity; direct grants and code renewal compete atomically; perpetual and unlimited memberships retain correct occupancy",
  );
} finally {
  await h.dispose();
}
