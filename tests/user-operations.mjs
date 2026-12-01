import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { harness, A, U, now } from "./harness.mjs";
import { serveWorker, browserOptions } from "./worker-server.mjs";
const deliveries = new Map(),
  calls = [];
let failNext = false,
  loseNext = false;
const h = await harness(
  12,
  {
    ENVIRONMENT: "production",
    MAIL_FROM: "Xboard <notify@example.test>",
    RESEND_API_KEY: "re_test_never_real",
  },
  {
    assets: process.argv.includes("--browser"),
    outboundService: async (request) => {
      assert.equal(request.url, "https://api.resend.com/emails");
      assert.equal(
        request.headers.get("authorization"),
        "Bearer re_test_never_real",
      );
      const key = request.headers.get("idempotency-key"),
        body = await request.json();
      assert.ok(key.startsWith("xboard-email/"));
      calls.push({ key, body });
      if (failNext) {
        failNext = false;
        return new Response("temporary", { status: 503 });
      }
      const id = deliveries.get(key) ?? randomUUID();
      deliveries.set(key, id);
      if (loseNext) {
        loseNext = false;
        throw new Error("Mock lost reply");
      }
      return Response.json({ id });
    },
  },
);
const { api, request, run, one, grant } = h;
const detail = (uid) => api(A + "/user/detail?id=" + uid, 1);
const mailJob = async () => {
  await run("UPDATE job_state SET next_allowed_at=0 WHERE job='mail'");
  return api(A + "/system/jobs/run", 1, { job: "mail" });
};
let browser, server;
try {
  await api(
    A + "/user/batchCreate",
    2,
    {
      request_id: randomUUID(),
      emails: ["denied@example.test"],
      note: "Unauthorized request",
    },
    403,
  );
  const create = {
    request_id: randomUUID(),
    emails: ["created-one@example.test", "created-two@example.test"],
    note: "Operational initial accounts",
  };
  const created = await Promise.all([
    request(A + "/user/batchCreate", 1, create),
    request(A + "/user/batchCreate", 1, create),
  ]);
  assert.deepEqual(
    created.map((response) => response.status).sort(),
    [200, 201],
  );
  const payloads = await Promise.all(
      created.map((response) => response.json()),
    ),
    initial = payloads.find((value) => value.data.credentials_available).data;
  assert.equal(
    payloads.filter((value) => value.data.credentials_available).length,
    1,
  );
  assert.equal(initial.users.length, 2);
  for (const user of initial.users) {
    assert.match(user.password, /^[a-f0-9]{32}$/);
    const row = await one(
      "SELECT password,plan_id,email_verified_at FROM v2_user WHERE id=?",
      user.id,
    );
    assert.match(row.password, /^\$argon2id\$/);
    assert.equal(row.plan_id, null);
    assert.equal(row.email_verified_at, null);
  }
  const replay = await api(A + "/user/batchCreate", 1, create);
  assert.equal(replay.credentials_available, false);
  assert.equal(replay.users[0].password, undefined);
  await api(
    A + "/user/batchCreate",
    1,
    { ...create, emails: ["changed@example.test"] },
    409,
  );
  const duplicate = {
    request_id: randomUUID(),
    emails: ["new-before-duplicate@example.test", "created-one@example.test"],
    note: "Verify atomic duplicate rejection",
  };
  await api(A + "/user/batchCreate", 1, duplicate, 409);
  assert.equal(
    await one("SELECT id FROM v2_user WHERE email=?", duplicate.emails[0]),
    null,
  );
  assert.equal(
    await one(
      "SELECT id FROM admin_user_operation WHERE id=?",
      duplicate.request_id,
    ),
    null,
  );
  await api(
    A + "/user/batchCreate",
    1,
    {
      ...create,
      request_id: randomUUID(),
      emails: Array.from(
        { length: 11 },
        (_, i) => `too-many-${i}@example.test`,
      ),
    },
    422,
  );
  const logged = await api("/api/v1/passport/auth/login", 0, {
    email: initial.users[0].email,
    password: initial.users[0].password,
  });
  assert.ok(logged.auth_data);
  assert.equal(
    (
      await request(A + "/user/detail?id=" + initial.users[0].id, 1)
    ).headers.get("cache-control"),
    "no-store",
  );
  console.log(
    "✓ bounded create, concurrent one-time credentials, real Argon2 login and atomic duplicate rollback",
  );

  const targets = [await detail(3), await detail(4)];
  const batch = {
    request_id: randomUUID(),
    users: targets.map((user) => ({
      id: user.id,
      config_version: user.config_version,
    })),
    banned: true,
    note: "Bounded batch suspension",
  };
  await run("UPDATE v2_user SET config_version=config_version+1 WHERE id=4");
  await api(A + "/user/batchUpdate", 1, batch, 409);
  assert.equal((await one("SELECT banned FROM v2_user WHERE id=3")).banned, 0);
  assert.equal(
    (await one("SELECT COUNT(*) AS n FROM sessions WHERE user_id=3")).n,
    1,
  );
  batch.users[1].config_version = (await detail(4)).config_version;
  const banned = await Promise.all([
    api(A + "/user/batchUpdate", 1, batch),
    api(A + "/user/batchUpdate", 1, batch),
  ]);
  assert.equal(banned.filter((value) => value.replayed).length, 1);
  assert.equal(
    (await one("SELECT COUNT(*) AS n FROM sessions WHERE user_id IN(3,4)")).n,
    0,
  );
  await api(
    A + "/user/batchUpdate",
    1,
    {
      ...batch,
      request_id: randomUUID(),
      users: [{ id: 1, config_version: 1 }],
    },
    409,
  );
  await api(A + "/user/batchUpdate", 1, {
    request_id: randomUUID(),
    users: await Promise.all(
      [3, 4].map(async (id) => ({
        id,
        config_version: (await detail(id)).config_version,
      })),
    ),
    banned: false,
    note: "Restore both bounded accounts",
  });
  console.log(
    "✓ batch CAS is all-or-nothing, concurrent idempotency and admin protection",
  );

  await grant(5);
  const original = await one("SELECT uuid,token FROM v2_user WHERE id=5");
  const reset = {
    id: 5,
    config_version: (await detail(5)).config_version,
    request_id: randomUUID(),
    note: "Rotate compromised subscription",
  };
  await api(A + "/user/resetSubscription", 1, reset);
  const rotated = await one("SELECT uuid,token FROM v2_user WHERE id=5");
  assert.notEqual(rotated.uuid, original.uuid);
  assert.notEqual(rotated.token, original.token);
  await api(A + "/user/resetSubscription", 1, reset);
  assert.deepEqual(
    await one("SELECT uuid,token FROM v2_user WHERE id=5"),
    rotated,
  );
  assert.equal(
    (await request("/api/v1/client/subscribe?token=" + original.token, 0))
      .status,
    403,
  );
  const archive = {
    id: 5,
    config_version: (await detail(5)).config_version,
    request_id: randomUUID(),
    note: "Retain history while retiring user",
  };
  await api(A + "/user/archive", 1, archive);
  await api(A + "/user/archive", 1, archive);
  const archived = await detail(5);
  assert.ok(archived.archived_at);
  assert.equal(archived.banned, 1);
  assert.equal(archived.plan_id, null);
  assert.ok((await api(A + "/user/serviceHistory?id=5", 1)).length > 0);
  await api(A + "/user/update", 1, { id: 5, banned: false }, 409);
  await assert.rejects(
    () => run("UPDATE v2_user SET banned=0 WHERE id=5"),
    /user_archived/,
  );
  await assert.rejects(
    () => run("DELETE FROM v2_user WHERE id=5"),
    /user_history_protected/,
  );
  assert.equal(
    (await request("/api/v1/client/subscribe?token=" + rotated.token, 0))
      .status,
    403,
  );
  console.log(
    "✓ subscription credential revocation and irreversible archive retain audit/service history",
  );

  await run("UPDATE v2_user SET email='+formula@example.test' WHERE id=6");
  const csv = await request(A + "/user/export", 1),
    text = await csv.text();
  assert.equal(csv.status, 200);
  assert.match(text, /"'\+formula@example\.test"/);
  assert.ok(!/password|token|uuid/.test(text));
  assert.ok(!text.includes(rotated.token));
  assert.equal(csv.headers.get("cache-control"), "private, no-store");
  await api(A + "/server/manage/save", 1, {
    name: "Ranking node",
    type: "vmess",
    host: "127.0.0.1",
    port: 10001,
    server_port: 10001,
    group_ids: [1],
  });
  const node = (await one("SELECT id FROM v2_server WHERE name='Ranking node'"))
    .id;
  const day = Math.floor(now() / 86400) * 86400,
    date = new Date(day * 1000).toISOString().slice(0, 10);
  await run(
    "INSERT INTO user_traffic_daily(user_id,node_id,day,u,d,raw_u,raw_d) VALUES(2,?,?,10,20,5,10),(6,?,?,40,50,20,25)",
    node,
    day,
    node,
    day,
  );
  const rank = await api(
    A + `/stat/ranking?start=${date}&end=${date}&kind=user`,
    1,
  );
  assert.deepEqual(
    rank.rows.map((row) => row.id),
    [6, 2],
  );
  assert.equal(rank.days[0].u, 50);
  const nodes = await api(
    A + `/stat/ranking?start=${date}&end=${date}&kind=node`,
    1,
  );
  assert.equal(nodes.rows[0].total, 120);
  await run(
    "UPDATE user_traffic_daily SET raw_u=9007199254740991,raw_d=1 WHERE user_id=6 AND day=?",
    day,
  );
  await api(
    A + `/stat/ranking?start=${date}&end=${date}&kind=node`,
    1,
    undefined,
    422,
  );
  await run(
    "UPDATE user_traffic_daily SET raw_u=20,raw_d=25 WHERE user_id=6 AND day=?",
    day,
  );
  await api(A + "/stat/ranking?start=2026-02-30", 1, undefined, 422);
  await api(
    A + "/stat/ranking?start=2020-01-01&end=2026-01-01",
    1,
    undefined,
    422,
  );
  console.log(
    "✓ secret-free formula-safe CSV and date-filtered user/node rankings",
  );

  await run(
    "UPDATE v2_user SET email_verified_at=unixepoch() WHERE id IN(2,7,8,9,10,11,12)",
  );
  await grant(2, { expired_at: now() + 3600 });
  await run("UPDATE v2_user SET u=1600000 WHERE id=2");
  await grant(10, { expired_at: now() + 2 * 86400 });
  await run("UPDATE v2_user SET u=2000000 WHERE id=10");
  await grant(12, { expired_at: now() + 2 * 86400 });
  await run("UPDATE v2_user SET u=1599999 WHERE id=12");
  const prefs = await api(U + "/notification/preferences", 2);
  assert.equal(prefs.announcements, false);
  const next = {
    revision: prefs.revision,
    remind_expire: true,
    remind_traffic: true,
    announcements: true,
  };
  const preferenceResults = await Promise.all([
    request(U + "/notification/preferences", 2, next),
    request(U + "/notification/preferences", 2, next),
  ]);
  assert.deepEqual(
    preferenceResults.map((response) => response.status).sort(),
    [200, 409],
  );
  failNext = true;
  await mailJob();
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM notification_event WHERE user_id=2 AND kind IN('expiry','traffic')",
      )
    ).n,
    2,
  );
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM notification_event WHERE user_id IN(10,12)",
      )
    ).n,
    0,
  );
  const retry = await one("SELECT id FROM mail_outbox WHERE status='retry'");
  assert.ok(retry);
  await run("UPDATE mail_outbox SET available_at=0 WHERE status='retry'");
  await mailJob();
  assert.equal(
    calls.filter((call) => call.key === "xboard-email/" + retry.id).length,
    2,
  );
  const deliveryCount = deliveries.size;
  await mailJob();
  assert.equal(deliveries.size, deliveryCount);
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM mail_outbox WHERE status='sent' AND (body IS NOT NULL OR to_email IS NOT NULL)",
      )
    ).n,
    0,
  );
  console.log(
    "✓ verified-email preferences CAS, reminder thresholds, stable retry keys and payload erasure",
  );

  // A lost provider response retries the same immutable campaign payload.
  const campaign = {
    request_id: randomUUID(),
    subject: "Selected announcement",
    content: "Plain text administrative notice",
    audience: "all",
    user_ids: [],
  };
  await Promise.all([
    api(A + "/mail/campaign", 1, campaign, 201),
    api(A + "/mail/campaign", 1, campaign, 201),
  ]);
  await api(
    A + "/mail/campaign",
    1,
    { ...campaign, content: "Another body" },
    409,
  );
  loseNext = true;
  await mailJob();
  await run("UPDATE mail_outbox SET available_at=0 WHERE status='retry'");
  await mailJob();
  const campaignCalls = calls.filter(
    (call) => call.body.subject === campaign.subject,
  );
  assert.equal(campaignCalls.length, 2);
  assert.equal(campaignCalls[0].key, campaignCalls[1].key);
  assert.deepEqual(campaignCalls[0].body, campaignCalls[1].body);
  const recipients = await h.db
    .prepare("SELECT user_id FROM notification_event WHERE campaign_id=?")
    .bind(campaign.request_id)
    .all();
  assert.deepEqual(
    recipients.results.map((row) => row.user_id),
    [2],
  );
  assert.equal(
    (
      await one(
        "SELECT content FROM mail_campaign WHERE id=?",
        campaign.request_id,
      )
    ).content,
    null,
  );
  const waiting = {
    ...campaign,
    request_id: randomUUID(),
    subject: "Cancelled before expansion",
  };
  await api(A + "/mail/campaign", 1, waiting, 201);
  await api(A + "/mail/cancel", 1, { id: waiting.request_id });
  await mailJob();
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM notification_event WHERE campaign_id=?",
        waiting.request_id,
      )
    ).n,
    0,
  );
  assert.equal(
    (await api(A + "/mail/campaigns", 1)).find(
      (row) => row.id === waiting.request_id,
    ).state,
    "cancelled",
  );
  // Worker termination during its last allowed send attempt must be terminal, not stuck forever.
  await run(
    "INSERT INTO mail_outbox(id,from_email,to_email,subject,body,status,attempts,available_at,expires_at,created_at,lease_owner,lease_until) VALUES('exhausted','x@example.test','y@example.test','s','b','sending',5,0,unixepoch()+1000,unixepoch(),'old',0)",
  );
  await mailJob();
  assert.equal(
    (await one("SELECT status FROM mail_outbox WHERE id='exhausted'")).status,
    "failed",
  );
  assert.deepEqual(
    (await h.db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  console.log(
    "✓ consented campaign cursor/idempotency/cancellation, bounded outbox recovery and foreign keys",
  );

  // Revoking a preference cancels a persisted provider retry before another send.
  await grant(7, { expired_at: now() + 3600 });
  failNext = true;
  await mailJob();
  const waitingReply = await one(
    "SELECT m.id FROM mail_outbox m JOIN notification_event e ON e.id=m.notification_id WHERE e.user_id=7 AND m.status='retry'",
  );
  assert.ok(waitingReply);
  const p7 = await api(U + "/notification/preferences", 7);
  await api(U + "/notification/preferences", 7, {
    revision: p7.revision,
    remind_expire: false,
    remind_traffic: true,
    announcements: false,
  });
  assert.equal(
    (
      await one(
        "SELECT status,body FROM mail_outbox WHERE id=?",
        waitingReply.id,
      )
    ).status,
    "expired",
  );
  const beforeRevokeCalls = calls.length;
  await mailJob();
  assert.equal(calls.length, beforeRevokeCalls);

  // Renewing after a reminder was queued makes that old-generation retry obsolete.
  await grant(9, { expired_at: now() + 3600 });
  failNext = true;
  await mailJob();
  const staleReminder = await one(
    "SELECT m.id FROM mail_outbox m JOIN notification_event e ON e.id=m.notification_id WHERE e.user_id=9 AND e.kind='expiry' AND m.status='retry'",
  );
  assert.ok(staleReminder);
  await grant(9, { expired_at: now() + 10 * 86400 });
  const beforeRenewalCalls = calls.length;
  await run(
    "UPDATE mail_outbox SET available_at=0 WHERE id=?",
    staleReminder.id,
  );
  await mailJob();
  assert.equal(calls.length, beforeRenewalCalls);
  assert.equal(
    (await one("SELECT status FROM mail_outbox WHERE id=?", staleReminder.id))
      .status,
    "expired",
  );

  // Bound scanning and snapshot recipients even when new identities appear mid-campaign.
  await run(`WITH RECURSIVE seq(id) AS (SELECT 100 UNION ALL SELECT id+1 FROM seq WHERE id<210)
    INSERT INTO v2_user(id,email,password,uuid,token,email_verified_at)
    SELECT id,'bulk-'||id||'@example.test','fixture',printf('10000000-0000-4000-8000-%012d',id),lower(hex(randomblob(32))),unixepoch() FROM seq`);
  await run(
    "INSERT INTO notification_preferences(user_id,announcements) SELECT id,1 FROM v2_user WHERE id>=100",
  );
  const largeCampaign = {
    ...campaign,
    request_id: randomUUID(),
    subject: "Bounded expansion",
  };
  await api(A + "/mail/campaign", 1, largeCampaign, 201);
  await run(
    "INSERT INTO v2_user(id,email,password,uuid,token,email_verified_at) VALUES(999,'later@example.test','fixture',?,lower(hex(randomblob(32))),unixepoch())",
    randomUUID(),
  );
  await run(
    "INSERT INTO notification_preferences(user_id,announcements) VALUES(999,1)",
  );
  const firstBatch = await mailJob();
  assert.ok(firstBatch.counts.campaign_recipients <= 100);
  assert.ok(firstBatch.counts.notifications_queued <= 20);
  assert.ok(
    (await one("SELECT cursor FROM notification_scan WHERE id=1")).cursor > 0,
  );
  assert.equal(
    (
      await one(
        "SELECT state FROM mail_campaign WHERE id=?",
        largeCampaign.request_id,
      )
    ).state,
    "queued",
  );
  for (let i = 0; i < 3; i++) await mailJob();
  assert.equal(
    (
      await one(
        "SELECT state FROM mail_campaign WHERE id=?",
        largeCampaign.request_id,
      )
    ).state,
    "completed",
  );
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM notification_event WHERE campaign_id=?",
        largeCampaign.request_id,
      )
    ).n,
    112,
  );
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM notification_event WHERE campaign_id=? AND user_id=999",
        largeCampaign.request_id,
      )
    ).n,
    0,
  );
  const fixedCount = (
    await one(
      "SELECT COUNT(*) AS n FROM notification_event WHERE campaign_id=?",
      largeCampaign.request_id,
    )
  ).n;
  await mailJob();
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM notification_event WHERE campaign_id=?",
        largeCampaign.request_id,
      )
    ).n,
    fixedCount,
  );
  await api(A + "/mail/cancel", 1, { id: largeCampaign.request_id });
  await mailJob();
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM notification_event WHERE campaign_id=? AND status='queued'",
        largeCampaign.request_id,
      )
    ).n,
    0,
  );

  // Both credential/rights operations use the same user config version, so only one wins.
  const beforeRace = await detail(11),
    version = beforeRace.config_version;
  const raceInputs = [
    {
      request_id: randomUUID(),
      id: 11,
      config_version: version,
      note: "Race archive safely",
    },
    {
      request_id: randomUUID(),
      id: 11,
      config_version: version,
      note: "Race subscription rotation",
    },
  ];
  const race = await Promise.all([
    request(A + "/user/archive", 1, raceInputs[0]),
    request(A + "/user/resetSubscription", 1, raceInputs[1]),
  ]);
  assert.deepEqual(race.map((response) => response.status).sort(), [200, 409]);
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM admin_user_operation_item WHERE user_id=11",
      )
    ).n,
    1,
  );
  console.log(
    "✓ opt-out cancels retry, 100-user scan/20-payload bounds, recipient snapshot and competing identity CAS",
  );

  if (process.argv.includes("--browser")) {
    const { chromium, expect } = await import("@playwright/test"),
      errors = [];
    server = await serveWorker({
      worker: () => h.mf,
      allowedOrigin: "https://panel.test",
      onError: (error) => errors.push(String(error)),
    });
    browser = await chromium.launch(browserOptions);
    const context = await browser.newContext();
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === server.origin
        ? route.continue()
        : route.abort(),
    );
    await context.addCookies([
      {
        name: "xboard_session",
        value: h.tokens[0],
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    context.on("page", (page) =>
      page.on("pageerror", (error) => errors.push(error.message)),
    );
    const page = await context.newPage();
    await page.goto(server.origin + "/admin/users");
    await expect(
      page.getByRole("heading", { name: "用户管理", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "批量创建用户", exact: true })
      .click();
    await page.getByLabel("邮箱列表").fill("browser-created@example.test");
    await page
      .getByLabel("操作原因（至少 5 字）")
      .fill("Browser account provisioning");
    await page
      .getByRole("button", { name: "创建并显示凭据", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "创建结果", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("dialog").locator("code")).toHaveText(
      /^[a-f0-9]{32}$/,
    );
    await page
      .getByRole("button", { name: "已保存，关闭", exact: true })
      .click();
    await page.getByLabel("选择 browser-created@example.test").check();
    await page
      .getByRole("button", { name: "批量封禁（1）", exact: true })
      .click();
    await page
      .getByLabel("操作原因（至少 5 字）")
      .fill("Browser suspension verification");
    await page.getByRole("button", { name: "确认操作", exact: true }).click();
    await expect(
      page.getByRole("row").filter({ hasText: "browser-created@example.test" }),
    ).toContainText("已封禁");
    await page.goto(server.origin + "/admin/traffic");
    await page.getByLabel("开始日期（UTC）").fill(date);
    await page.getByLabel("结束日期（UTC）").fill(date);
    await page.getByLabel("排名对象").selectOption("node");
    await page.getByRole("button", { name: "查询排名", exact: true }).click();
    await expect(
      page.getByRole("cell", { name: "Ranking node" }),
    ).toBeVisible();
    await page.goto(server.origin + "/admin/notices");
    await page
      .getByRole("button", { name: "创建群发邮件", exact: true })
      .click();
    await page.getByLabel("邮件主题").fill("Browser mail queue");
    await page
      .getByLabel("纯文本正文")
      .fill("Only mock mail, never real email.");
    await page
      .getByRole("button", { name: "确认创建发送队列", exact: true })
      .click();
    await expect(
      page.getByRole("row").filter({ hasText: "Browser mail queue" }),
    ).toBeVisible();
    const screenshots = fileURLToPath(
      new URL("../build/user-operations-browser/", import.meta.url),
    );
    await mkdir(screenshots, { recursive: true });
    await page.screenshot({
      path: join(screenshots, "admin-notifications.png"),
      fullPage: true,
    });
    const userContext = await browser.newContext();
    await userContext.route("**/*", (route) =>
      new URL(route.request().url()).origin === server.origin
        ? route.continue()
        : route.abort(),
    );
    await userContext.addCookies([
      {
        name: "xboard_session",
        value: h.tokens[1],
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    const profile = await userContext.newPage();
    profile.on("pageerror", (error) => errors.push(error.message));
    await profile.goto(server.origin + "/profile");
    await profile.getByLabel("接收管理员群发公告").uncheck();
    await profile
      .getByRole("button", { name: "保存通知偏好", exact: true })
      .click();
    await expect(profile.getByText("通知偏好已保存。")).toBeVisible();
    assert.equal(
      (await api(U + "/notification/preferences", 2)).announcements,
      false,
    );
    await profile.screenshot({
      path: join(screenshots, "profile-notifications.png"),
      fullPage: true,
    });
    assert.deepEqual(errors, []);
    console.log(
      "✓ real browser bulk create/ban, ranking date filters, campaign queue and preference persistence",
    );
  }
  console.log(
    "User operations and notifications integration passed. No real email was sent.",
  );
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
