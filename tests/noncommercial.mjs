import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { A, U, harness, now } from "./harness.mjs";
import { readFile, readdir } from "node:fs/promises";
import { Miniflare } from "miniflare";
import { statements } from "./sql.mjs";

// Validate the installation boundary in isolated databases, before exercising
// the production Worker. Existing development state must fail without mutation.
const installFixture = new Miniflare({
  modules: true,
  script: "export default {fetch:()=>new Response('installation fixture')}",
  compatibilityDate: "2026-11-17",
  d1Databases: ["FRESH", "EXISTING"],
});
try {
  const directory = new URL(
    "../packages/database/migrations/",
    import.meta.url,
  );
  const parts = await Promise.all(
    (await readdir(directory))
      .filter((name) => name.endsWith(".sql"))
      .sort()
      .map(async (name) =>
        statements(await readFile(new URL(name, directory), "utf8")),
      ),
  );
  const fresh = await installFixture.getD1Database("FRESH");
  const objects = async (db) =>
    (
      await db
        .prepare(
          "SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type,name",
        )
        .all()
    ).results;
  for (const part of parts) {
    const before = await objects(fresh),
      broken = [...part];
    broken.splice(
      Math.floor(part.length / 2),
      0,
      "INSERT INTO missing_install_fixture VALUES(1)",
    );
    await assert.rejects(
      fresh.batch(broken.map((sql) => fresh.prepare(sql))),
      /missing_install_fixture/,
    );
    assert.deepEqual(
      await objects(fresh),
      before,
      "Failed installation must roll back DDL and triggers",
    );
    await fresh.batch(part.map((sql) => fresh.prepare(sql)));
  }
  assert.deepEqual(
    (await fresh.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  const existing = await installFixture.getD1Database("EXISTING");
  await existing.batch([
    existing.prepare(
      "CREATE TABLE v2_user(id INTEGER PRIMARY KEY,balance INTEGER)",
    ),
    existing.prepare("INSERT INTO v2_user VALUES(1,1234)"),
  ]);
  const before = await objects(existing);
  await assert.rejects(
    existing.batch(parts[0].map((sql) => existing.prepare(sql))),
    /already exists/,
  );
  assert.deepEqual(
    await objects(existing),
    before,
    "A nonempty old development schema is not silently converted",
  );
  assert.deepEqual(
    (await existing.prepare("SELECT * FROM v2_user").all()).results,
    [{ id: 1, balance: 1234 }],
  );
  console.log(
    "✓ fresh installation rolls back DDL/trigger errors; incompatible development state is rejected without changing its schema or data",
  );
} finally {
  await installFixture.dispose();
}

const h = await harness(5);
const { api, request, run, one, nodeToken } = h;
const all = async (sql, ...values) =>
  (
    await h.db
      .prepare(sql)
      .bind(...values)
      .all()
  ).results;
try {
  const removedTables = [
    "plan_price",
    "v2_invite_code",
    "wallet_ledger",
    "v2_order",
    "payment_receipt",
    "v2_commission_log",
    "v2_coupon",
    "service_dependency",
    "commission_reversal",
    "payment_refund",
    "payment_dispute",
    "commission_withdrawal",
    "commission_debt_payment",
    "payment_event_inbox",
    "payment_exception",
    "registration_event",
    "retired_commerce_settings",
  ];
  const objects = await all(
    "SELECT name,type FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'",
  );
  for (const name of removedTables) {
    assert.ok(
      !objects.some((object) => object.name === name),
      name + " must not exist",
    );
    await assert.rejects(run("SELECT * FROM " + name), /no such table/);
  }
  assert.ok(!objects.some((object) => object.name.startsWith("retired_")));
  for (const [table, removed] of [
    [
      "v2_user",
      [
        "balance",
        "commission_balance",
        "commission_debt",
        "invite_user_id",
        "service_value",
        "payment_hold",
        "upgrade_order_id",
      ],
    ],
    ["v2_plan", ["prices", "sell", "show"]],
    ["traffic_reset_event", ["order_id"]],
  ]) {
    const columns = (await all("PRAGMA table_info(" + table + ")")).map(
      (column) => column.name,
    );
    for (const column of removed)
      assert.ok(
        !columns.includes(column),
        table + "." + column + " must not exist",
      );
  }
  for (const job of ["stripe_reconcile", "payment_events", "refunds"])
    await assert.rejects(
      run("INSERT INTO job_state(job) VALUES(?)", job),
      /CHECK constraint/,
    );
  await run("UPDATE v2_plan SET capacity_limit=1 WHERE id=2");
  await run(
    "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids) VALUES(1,'Fixture','vmess','127.0.0.1',443,443,'[1]')",
  );
  console.log(
    "✓ fresh D1 baseline contains no commercial tables, financial columns, obsolete jobs or retirement triggers",
  );
  for (const [path, method] of [
    [U + "/order/fetch", "GET"],
    [U + "/order/detail?trade_no=x", "GET"],
    [U + "/order/getPaymentMethod", "GET"],
    [U + "/order/save", "POST"],
    [U + "/order/checkout", "POST"],
    [U + "/order/cancel", "POST"],
    [U + "/invite/fetch", "GET"],
    [U + "/invite/details", "GET"],
    [U + "/invite/save", "POST"],
    [U + "/wallet/fetch", "GET"],
    [U + "/transfer", "POST"],
    [U + "/commission/withdraw", "GET"],
    [U + "/commission/withdraw", "POST"],
    [U + "/commission/settleDebt", "POST"],
    [U + "/coupon/check", "POST"],
    [A + "/order/fetch", "GET"],
    [A + "/order/refund", "POST"],
    [A + "/order/reconcileRefunds", "POST"],
    [A + "/order/refunds", "GET"],
    [A + "/order/disputes", "GET"],
    [A + "/order/events", "GET"],
    [A + "/order/exceptions", "GET"],
    [A + "/user/credit", "POST"],
    [A + "/user/releasePaymentHold", "POST"],
    [A + "/coupon/fetch", "GET"],
    [A + "/coupon/save", "POST"],
    [A + "/commission/withdraw/fetch", "GET"],
    [A + "/commission/withdraw/review", "POST"],
    ["/api/v1/guest/payment/notify/stripe", "POST"],
  ])
    await api(path, 1, method === "POST" ? {} : undefined, 404);
  const config = await api(A + "/config/fetch", 1);
  for (const field of [
    "service_mode",
    "currency",
    "commission_bps",
    "invite_force",
    "try_out_plan_id",
    "stripe_enabled",
  ])
    assert.equal(field in config, false, field + " is removed");
  const { mail_available: _, ...configWrite } = config;
  for (const field of [
    "service_mode",
    "currency",
    "commission_bps",
    "invite_force",
    "try_out_plan_id",
  ])
    await api(
      A + "/config/save",
      1,
      { ...configWrite, [field]: field === "service_mode" ? "commerce" : 1 },
      422,
    );
  await api(A + "/config/save", 1, configWrite);
  await api(
    "/api/v1/passport/auth/register",
    0,
    {
      email: "noinvite@example.test",
      password: randomBytes(24).toString("hex"),
      invite_code: "HISTORICAL",
    },
    422,
  );
  await api(
    "/api/v1/passport/auth/register",
    0,
    {
      email: "newrights@example.test",
      password: randomBytes(24).toString("hex"),
    },
    201,
  );
  const registered = await one(
    "SELECT id,plan_id FROM v2_user WHERE email='newrights@example.test'",
  );
  assert.equal(registered.plan_id, null);
  assert.ok(
    await one(
      "SELECT user_id FROM account_registration WHERE user_id=?",
      registered.id,
    ),
  );
  for (const path of [U + "/info", A + "/user/detail?id=2"]) {
    const user = await api(path, path.startsWith(A) ? 1 : 2);
    for (const field of [
      "balance",
      "commission_balance",
      "payment_hold",
      "upgrade_order_id",
      "commission_debt",
      "service_value",
      "pending_order_count",
      "pending_refund_count",
    ])
      assert.equal(field in user, false, field + " is removed");
  }
  const plan = (await api(A + "/plan/fetch", 1))[0];
  for (const field of [
    "prices",
    "sell",
    "show",
    "reserved_count",
    "available_periods",
    "is_sold_out",
  ])
    assert.equal(field in plan, false);
  assert.equal(typeof plan.is_full, "boolean");
  const template = {
    name: "New rights",
    group_id: 1,
    transfer_enable: 123456,
    renew: true,
  };
  await api(A + "/plan/save", 1, { ...template, prices: [] }, 422);
  await api(A + "/plan/save", 1, template);
  assert.deepEqual(await api("/api/v1/guest/plan/fetch", 0), []);
  console.log(
    "✓ Removed routes return 404, strict schemas reject commercial parameters, registration has no invitation/trial and DTOs contain rights only",
  );

  const grant = async (uid, extra = {}) => {
    const u = await api(A + "/user/detail?id=" + uid, 1);
    return api(A + "/user/update", 1, {
      id: uid,
      request_id: randomUUID(),
      config_version: u.config_version,
      note: "Noncommercial entitlement grant",
      plan_id: 1,
      group_id: 1,
      transfer_enable: 3000000,
      expired_at: now() + 86400 * 30,
      speed_limit: 27,
      device_limit: 2,
      reset_traffic_method: "monthly",
      reset_usage: true,
      ...extra,
    });
  };
  await grant(2);
  await grant(3, { plan_id: 2 });
  const p2 = (await api(A + "/plan/fetch", 1)).find((p) => p.id === 2);
  assert.equal(p2.active_count, 1);
  assert.equal(p2.remaining_capacity, 0);
  assert.equal(p2.is_full, true);
  await api(A + "/user/resetTraffic", 1, {
    id: 2,
    request_id: randomUUID(),
    reason: "Explicit administrator requested usage reset",
  });
  const generated = await api(
    A + "/gift-card/generate-codes",
    1,
    {
      request_id: randomUUID(),
      name: "Pure renewal",
      plan_id: 1,
      days: 7,
      quantity: 1,
      max_uses: 1,
      per_user_limit: 1,
    },
    201,
  );
  const code = generated.codes[0].code,
    preview = await api(U + "/gift-card/check", 2, { code });
  assert.equal(preview.can_redeem, true);
  const rid = randomUUID(),
    oldExpiry = (await one("SELECT expired_at FROM v2_user WHERE id=2"))
      .expired_at;
  const uses = await Promise.all(
    Array.from({ length: 6 }, () =>
      api(U + "/gift-card/redeem", 2, {
        code,
        request_id: rid,
        config_version: preview.config_version,
      }),
    ),
  );
  assert.equal(new Set(uses.map((r) => r.id)).size, 1);
  assert.equal(
    (await one("SELECT expired_at FROM v2_user WHERE id=2")).expired_at,
    oldExpiry + 7 * 86400,
  );
  const subscription = await one("SELECT token FROM v2_user WHERE id=2");
  const sub = await request(
    "/api/v1/client/subscribe?flag=sing_box&token=" + subscription.token,
    0,
  );
  assert.equal(sub.status, 200);
  const users = await (
    await request(
      "/api/v1/server/UniProxy/user?node_id=1&token=" + nodeToken,
      0,
    )
  ).json();
  assert.ok(users.users.some((u) => u.id === 2));
  await run(
    "UPDATE v2_user SET u=345,d=678,next_reset_at=unixepoch()-60,reset_day=1,reset_month=1 WHERE id=2",
  );
  const reset = await api(A + "/system/jobs/run", 1, {
    job: "traffic_reset",
  });
  assert.equal(reset.status, "succeeded");
  assert.equal(
    (await one("SELECT u+d AS used FROM v2_user WHERE id=2")).used,
    0,
  );
  await api(A + "/system/jobs/run", 1, { job: "cleanup" });
  await api(A + "/system/jobs/run", 1, { job: "refunds" }, 422);
  const status = await api(A + "/system/status", 1);
  assert.deepEqual(
    status.jobs.map((v) => v.job),
    ["traffic_reset", "cleanup", "mail"],
  );
  assert.equal("stripe_configured" in status, false);
  const overview = await api(A + "/stat/overview", 1);
  assert.equal(overview.renewals_today, 1);
  assert.equal("revenue" in overview, false);
  assert.equal("pending_orders" in overview, false);
  assert.deepEqual(await all("PRAGMA foreign_key_check"), []);
  console.log(
    "✓ Fresh baseline grants, capacity, renewal replay, subscriptions, node users and Cron operate without commercial tables",
  );
} finally {
  await h.dispose();
}
