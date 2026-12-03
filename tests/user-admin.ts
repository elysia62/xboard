import { required } from "./test-types.ts";
import type {
  AdminUserDetail,
  AdminNode,
  UserServiceEvent,
  UserProfile,
  AdminUser,
} from "@xboard/api-client";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness, A, now } from "./harness.ts";
const h = await harness(12);
const { run, one, api, request } = h;
const filterPath = (filters: unknown, extra = "") =>
  A +
  "/user/fetch?filters=" +
  encodeURIComponent(JSON.stringify(filters)) +
  extra;
try {
  await run("UPDATE v2_user SET is_admin=1 WHERE id=12");
  await run("UPDATE v2_plan SET capacity_limit=1 WHERE id=2");
  await run(
    "INSERT INTO v2_plan(id,name,group_id,transfer_enable,capacity_limit) VALUES(3,'Competitive',1,1000000,1)",
  );
  await h.grant(2);
  await run("UPDATE v2_user SET u=200,d=300 WHERE id=2");
  const detail = (uid = 2) =>
    api<AdminUserDetail & { service_generation: number }>(
      A + "/user/detail?id=" + uid,
      1,
    );
  const change = async (uid = 2, extra: Record<string, unknown> = {}) => ({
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
  await api<AdminUserDetail & { service_generation: number }>(
    A + "/user/detail?id=2",
    2,
    undefined,
    403,
  );
  await api<AdminUserDetail & { service_generation: number }>(
    A + "/user/detail?id=2",
    0,
    undefined,
    401,
  );
  await api<AdminUserDetail & { service_generation: number }>(
    A + "/user/detail?id=999999",
    1,
    undefined,
    404,
  );
  await api(A + "/user/update", 1, { id: 999999, banned: true }, 404);
  const before = await detail();
  assert.equal(before.plan_name, "Assigned");
  assert.equal(before.group_name, "Assigned");
  await run(
    "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids) VALUES(80,'Online fixture','vmess','fixture.test',443,443,'[1]'),(81,'Online duplicate','vmess','fixture.test',444,444,'[1]')",
  );
  await run(
    "INSERT INTO online_device(node_id,user_id,ip,seen_at) VALUES(80,2,'192.0.2.1',unixepoch()),(81,2,'192.0.2.1',unixepoch()),(80,2,'192.0.2.2',unixepoch()),(80,2,'192.0.2.3',unixepoch()-600),(80,2,'192.0.2.4',unixepoch()+600)",
  );
  assert.equal(
    (await detail()).online_count,
    2,
    "Online devices deduplicate shared IPs across nodes and exclude stale records",
  );
  const connected = await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(
    filterPath([
      { field: "online_count", operator: "gt", value: 1 },
      { field: "plan_id", operator: "eq", value: 1 },
      { field: "total_used", operator: "eq", value: 500 },
      { field: "transfer_enable", operator: "gt", value: 500 },
      { field: "expired_at", operator: "gt", value: now() },
    ]),
    1,
  );
  assert.equal(connected.total, 1);
  assert.deepEqual(
    connected.items.map((user) => user.id),
    [2],
  );

  const listNodes = (query = "") =>
    api<AdminNode[]>(A + "/server/manage/getNodes" + query, 1);
  assert.equal(
    required((await listNodes()).find((node) => node.id === 80)).online,
    1,
  );
  await run("UPDATE v2_server SET enabled=0 WHERE id=80");
  assert.equal(
    required((await listNodes()).find((node) => node.id === 80)).online,
    0,
  );
  assert.equal((await detail()).online_count, 1);
  assert.equal(
    (
      await api<{ items: AdminUser[]; total: number }>(
        filterPath([{ field: "online_count", operator: "gt", value: 1 }]),
        1,
      )
    ).total,
    0,
  );
  await run("UPDATE v2_server SET enabled=1 WHERE id=80");
  assert.deepEqual(
    (await listNodes("?search=duplicate&sort=id&direction=desc")).map(
      (node) => node.id,
    ),
    [81],
  );
  assert.equal((await listNodes("?type=trojan")).length, 0);
  assert.equal((await listNodes("?group=2")).length, 0);
  assert.equal((await listNodes("?machine=standalone")).length, 2);
  assert.deepEqual(
    (await listNodes("?sort=id&direction=desc")).map((node) => node.id),
    [81, 80],
  );
  await api<AdminNode[]>(
    A + "/server/manage/getNodes?sort=id%20DESC%3BDROP%20TABLE%20v2_server",
    1,
    undefined,
    422,
  );
  await api<AdminNode[]>(
    A + "/server/manage/getNodes?machine=not-an-id",
    1,
    undefined,
    422,
  );

  for (const key of ["password", "uuid", "token", "token_hash"] as const)
    assert.equal(key in before, false);
  const countBefore = required(
    await one<{ n: number }>("SELECT COUNT(*) AS n FROM user_service_change"),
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
    required(
      await one<{ n: number }>("SELECT COUNT(*) AS n FROM user_service_change"),
    ).n,
    countBefore + 1,
  );
  const history = await api<UserServiceEvent[]>(
    A + "/user/serviceHistory?id=2",
    1,
  );
  assert.equal(required(history[0]).before.plan_id, 1);
  assert.equal(required(history[0]).after.plan_id, 2);
  assert.equal(required(history[0]).before.u, 200);
  assert.equal(required(history[0]).after.d, 300);
  const stored = await one(
    "SELECT *,reset_policy AS reset_traffic_method FROM v2_user WHERE id=2",
  );
  for (const [key, value] of Object.entries(required(history[0]).after))
    assert.equal(required(required(stored)[key]), value, key);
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
  const prior = await one<{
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
  }>("SELECT * FROM v2_user WHERE id=2");
  await run("UPDATE v2_user SET u=u+11,d=d+13 WHERE id=2");
  await api(A + "/user/update", 1, same);
  const kept = await one<{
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
  }>("SELECT * FROM v2_user WHERE id=2");
  assert.equal(required(kept).u, required(prior).u + 11);
  assert.equal(required(kept).d, required(prior).d + 13);
  for (const key of [
    "next_reset_at",
    "reset_day",
    "reset_month",
    "traffic_epoch",
  ] as const)
    assert.equal(required(required(kept)[key]), required(required(prior)[key]));
  const reinit = await change(2, {
    reset_usage: true,
    reset_traffic_method: "first_day_month",
  });
  await api(A + "/user/update", 1, reinit);
  const reset = await one<{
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
    }>("SELECT * FROM v2_user WHERE id=2"),
    date = new Date(required(reset).updated_at * 1000);
  assert.equal(
    required(reset).next_reset_at,
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / 1000,
  );
  assert.equal(required(reset).u + required(reset).d, 0);
  assert.equal(required(reset).traffic_epoch, required(kept).traffic_epoch + 1);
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
    required(
      await one<{ active_count: string | null }>(
        "SELECT active_count FROM plan_capacity_usage WHERE plan_id=3",
      ),
    ).active_count,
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
    required(
      await one<{ active_count: string | null }>(
        "SELECT active_count FROM plan_capacity_usage WHERE plan_id=2",
      ),
    ).active_count,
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
      required(history[0]).id,
    ),
    /immutable_service_change/,
  );
  await assert.rejects(
    run("DELETE FROM user_service_change WHERE id=?", required(history[0]).id),
    /immutable_service_change/,
  );
  const candidate = await change(11, { plan_id: 1 });
  await run(
    "CREATE TRIGGER test_grant_rollback AFTER INSERT ON user_service_change WHEN NEW.user_id=11 BEGIN SELECT RAISE(ABORT,'simulated_grant_failure'); END",
  );
  const logs = required(
    await one<{ n: number }>("SELECT COUNT(*) AS n FROM audit_log"),
  ).n;
  await api(A + "/user/update", 1, candidate, 422);
  assert.equal((await detail(11)).plan_id, null);
  assert.equal(
    required(await one<{ n: number }>("SELECT COUNT(*) AS n FROM audit_log")).n,
    logs,
  );
  await run("DROP TRIGGER test_grant_rollback");
  await api(A + "/user/update", 1, candidate);
  assert.deepEqual(
    (await h.db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  console.log(
    "✓ Competing grants cannot overfill a plan; revocation frees membership, invalid inputs are rejected and failed writes roll back entitlement/history/audit together",
  );
  const resetPath = A + "/user/resetPassword";
  const password = "AdministratorReset!42";
  await api(resetPath, 0, { id: 11, password }, 401);
  await api(resetPath, 2, { id: 11, password }, 403);
  await api(resetPath, 1, { id: 12, password }, 409);
  await api(resetPath, 1, { id: 999999, password }, 404);
  await api(resetPath, 1, { id: 11, password: "short" }, 422);
  await api(resetPath, 1, { id: 11, password: "密".repeat(50) }, 422);
  const credentialsBefore = await one<{
    uuid: string;
    token: string;
    password: string;
  }>("SELECT uuid,token,password FROM v2_user WHERE id=11");
  await run(
    "CREATE TRIGGER test_reset_rollback BEFORE INSERT ON audit_log WHEN NEW.action='user.reset_password' BEGIN SELECT RAISE(ABORT,'simulated_reset_failure'); END",
  );
  await api(resetPath, 1, { id: 11, password }, 422);
  assert.deepEqual(
    await one<{ uuid: string; token: string; password: string }>(
      "SELECT uuid,token,password FROM v2_user WHERE id=11",
    ),
    credentialsBefore,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM sessions WHERE user_id=11",
      ),
    ).n,
    1,
  );
  await run("DROP TRIGGER test_reset_rollback");
  await api(resetPath, 1, { id: 11, password });
  const credentialsAfter = await one<{
    uuid: string;
    token: string;
    password: string;
  }>("SELECT uuid,token,password FROM v2_user WHERE id=11");
  assert.match(required(credentialsAfter).password, /^\$argon2id\$/);
  assert.equal(
    required(credentialsAfter).uuid,
    required(credentialsBefore).uuid,
  );
  assert.equal(
    required(credentialsAfter).token,
    required(credentialsBefore).token,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM sessions WHERE user_id=11",
      ),
    ).n,
    0,
  );
  await api<UserProfile>("/api/v1/user/info", 11, undefined, 401);
  await api<{ auth_data: string; is_admin: boolean }>(
    "/api/v1/passport/auth/login",
    0,
    {
      email: "user11@example.test",
      password,
    },
  );
  const audit = await one<{ detail: string }>(
    "SELECT detail FROM audit_log WHERE action='user.reset_password' AND target='11'",
  );
  assert.deepEqual(JSON.parse(required(audit).detail), {});
  await run("UPDATE v2_user SET archived_at=unixepoch(),banned=1 WHERE id=11");
  await api(resetPath, 1, { id: 11, password }, 409);
  console.log(
    "✓ Administrator password reset validates authorization and byte limits, revokes sessions, preserves subscription credentials and rolls back with its audit record",
  );
  await run(
    "WITH RECURSIVE ids(id) AS (SELECT 100 UNION ALL SELECT id+1 FROM ids WHERE id<159) INSERT INTO v2_user(id,email,password,uuid,token,banned) SELECT id,'paging-'||id||'@example.test','unused',lower(hex(randomblob(16))),lower(hex(randomblob(32))),id%2 FROM ids",
  );
  const firstPage = await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(A + "/user/fetch?search=paging-&sort=id&direction=asc&page=1", 1);
  const secondPage = await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(A + "/user/fetch?search=paging-&sort=id&direction=asc&page=2", 1);
  assert.deepEqual(
    firstPage.items.map((user) => user.id),
    Array.from({ length: 20 }, (_, i) => i + 100),
  );
  assert.deepEqual(
    secondPage.items.map((user) => user.id),
    Array.from({ length: 20 }, (_, i) => i + 120),
  );
  assert.equal(firstPage.total, 60);
  assert.equal(firstPage.per_page, 20);
  const largePage = await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(A + "/user/fetch?search=paging-&per_page=100", 1);
  assert.equal(largePage.items.length, 60);
  const lastPage = await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(
    A + "/user/fetch?search=paging-&per_page=50&page=2&sort=id&direction=asc",
    1,
  );
  assert.equal(lastPage.items.length, 10);
  assert.equal(required(lastPage.items[0]).id, 150);
  const emptyPage = await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(A + "/user/fetch?search=paging-&page=5", 1);
  assert.equal(emptyPage.items.length, 0);
  assert.equal(emptyPage.total, 60);
  for (const invalid of [
    "page=0",
    "page=-1",
    "page=1.5",
    "per_page=1000000",
    "per_page=NaN",
  ] as const)
    await api<{
      items: AdminUser[];
      total: number;
      per_page: number;
      page: number;
    }>(A + "/user/fetch?" + invalid, 1, undefined, 422);
  const descending = await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(A + "/user/fetch?search=paging-&sort=id&direction=desc", 1);
  assert.equal(required(descending.items[0]).id, 159);
  const banned = await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(
    filterPath(
      [{ field: "banned", operator: "eq", value: 1 }],
      "&search=paging-",
    ),
    1,
  );
  assert.equal(banned.total, 30);
  assert.equal(banned.items.length, 20);
  assert.ok(banned.items.every((user) => user.banned === 1));
  const administrators = await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(filterPath([{ field: "is_admin", operator: "eq", value: 1 }]), 1);
  assert.deepEqual(
    administrators.items.map((user) => user.id),
    [12, 1],
  );
  const combined = await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(
    filterPath(
      [
        { field: "id", operator: "gt", value: 109 },
        { field: "id", operator: "lt", value: 151 },
        { field: "banned", operator: "eq", value: 0 },
      ],
      "&search=paging-&sort=id&direction=asc&page=2",
    ),
    1,
  );
  assert.equal(combined.total, 21);
  assert.deepEqual(
    combined.items.map((user) => user.id),
    [150],
  );
  const exact = await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(
    filterPath([
      { field: "email", operator: "eq", value: "PAGING-100@EXAMPLE.TEST" },
    ]),
    1,
  );
  assert.deepEqual(
    exact.items.map((user) => user.id),
    [100],
  );
  const partial = await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(
    filterPath([{ field: "email", operator: "contains", value: "PAGING-10" }]),
    1,
  );
  assert.equal(partial.total, 10);
  assert.equal(
    (
      await api<{ items: AdminUser[]; total: number }>(
        filterPath([{ field: "email", operator: "contains", value: "%" }]),
        1,
      )
    ).total,
    0,
  );
  assert.equal(
    (
      await api<{ items: AdminUser[]; total: number }>(
        filterPath([{ field: "email", operator: "eq", value: "' OR 1=1 --" }]),
        1,
      )
    ).total,
    0,
  );
  const credentials = await one<{ uuid: string; token: string }>(
    "SELECT uuid,token FROM v2_user WHERE id=100",
  );
  for (const field of ["uuid", "token"] as const) {
    const found = await api<{ items: AdminUser[]; total: number }>(
      filterPath([
        {
          field,
          operator: "eq",
          value: required(required(credentials)[field]),
        },
      ]),
      1,
    );
    assert.equal(found.total, 1);
    assert.equal(required(found.items[0]).id, 100);
    assert.equal("uuid" in required(found.items[0]), false);
    assert.equal("token" in required(found.items[0]), false);
  }
  for (const filters of [
    {},
    null,
    [{ field: "password", operator: "eq", value: "unused" }],
    [{ field: "id", operator: "eq OR 1=1", value: 100 }],
    [{ field: "id", operator: "contains", value: 100 }],
    [{ field: "id", operator: "eq", value: "100" }],
    [{ field: "banned", operator: "eq", value: 2 }],
    [{ field: "expired_at", operator: "gt", value: 253402300800 }],
    [{ field: "total_used", operator: "gt", value: 0.5 }],
    [
      {
        field: "transfer_enable",
        operator: "gt",
        value: Number.MAX_SAFE_INTEGER + 1,
      },
    ],
    [{ field: "token", operator: "eq", value: "a", ignored: true }],
    Array.from({ length: 11 }, () => ({
      field: "id",
      operator: "gt",
      value: 1,
    })),
  ] as const)
    await api<{
      items: AdminUser[];
      total: number;
      per_page: number;
      page: number;
    }>(filterPath(filters), 1, undefined, 422);
  await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(A + "/user/fetch?filters=%7B", 1, undefined, 422);
  await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(
    filterPath([{ field: "id", operator: "eq", value: 100 }]),
    2,
    undefined,
    403,
  );
  await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(
    filterPath([{ field: "id", operator: "eq", value: 100 }]),
    0,
    undefined,
    401,
  );
  await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(A + "/user/fetch?sort=password", 1, undefined, 422);
  await api<{
    items: AdminUser[];
    total: number;
    per_page: number;
    page: number;
  }>(
    A + "/user/fetch?sort=id%20DESC%3BDROP%20TABLE%20v2_user",
    1,
    undefined,
    422,
  );
  console.log(
    "✓ User list applies validated combined filters before pagination, counts the same results, preserves secret projection and rejects invalid operators/types/SQL fields",
  );
} finally {
  await h.dispose();
}
