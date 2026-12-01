import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { harness, A, U, now } from "./harness.mjs";
import { serveWorker, browserOptions } from "./worker-server.mjs";
const h = await harness(
  12,
  { ENVIRONMENT: "production" },
  {
    assets: process.argv.includes("--browser"),
    outboundService: async () => {
      throw new Error("User operations must not send email");
    },
  },
);
const { api, request, run, one, grant } = h;
const detail = (uid) => api(A + "/user/detail?id=" + uid, 1);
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

  for (const [path, uid, body] of [
    [U + "/notification/preferences", 2, undefined],
    [
      U + "/notification/preferences",
      2,
      {
        revision: 1,
        remind_expire: true,
        remind_traffic: true,
        announcements: true,
      },
    ],
    [
      A + "/mail/campaign",
      1,
      {
        request_id: randomUUID(),
        subject: "Removed",
        content: "Must not queue",
        audience: "all",
        user_ids: [],
      },
    ],
    [A + "/mail/campaigns", 1, undefined],
    [A + "/mail/cancel", 1, { id: randomUUID() }],
  ])
    await api(path, uid, body, 404);
  assert.equal((await one("SELECT COUNT(*) AS n FROM mail_outbox")).n, 0);
  console.log("✓ retired notification and campaign routes cannot queue mail");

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
    "✓ competing identity updates retain compare-and-swap protection",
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
    await page.getByRole("button", { name: "创建用户", exact: true }).click();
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
    await page.getByRole("button", { name: "操作", exact: true }).click();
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
    const screenshots = fileURLToPath(
      new URL("../build/user-operations-browser/", import.meta.url),
    );
    await mkdir(screenshots, { recursive: true });
    await page.screenshot({
      path: join(screenshots, "admin-user-operations.png"),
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
    await expect(profile.getByRole("switch")).toHaveCount(0);
    await expect(
      profile.getByRole("heading", { name: "修改密码", exact: true }),
    ).toBeVisible();
    await profile.screenshot({
      path: join(screenshots, "profile-account.png"),
      fullPage: true,
    });
    assert.deepEqual(errors, []);
    console.log(
      "✓ real browser bulk create/ban, ranking date filters and notification controls removed",
    );
  }
  console.log("User operations integration passed. No email was sent.");
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
