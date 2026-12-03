import type { ApiEnvelope } from "./test-types.ts";
import { required } from "./test-types.ts";
import type {
  AdminUserDetail,
  AdminUser,
  UserServiceEvent,
} from "@xboard/api-client";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { harness, A, U, now } from "./harness.ts";
import { serveWorker, browserOptions } from "./worker-server.ts";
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
interface GeneratedUsers {
  users: { id: number; email: string; password?: string }[];
  credentials_available: boolean;
  replayed: boolean;
}
const { api, request, run, one, grant } = h;
const detail = (uid: number) =>
  api<AdminUserDetail & { archived_at: number | null }>(
    A + "/user/detail?id=" + uid,
    1,
  );
let browser: import("@playwright/test").Browser | undefined,
  server: Awaited<ReturnType<typeof serveWorker>> | undefined;
try {
  await api<GeneratedUsers>(
    A + "/user/generate",
    2,
    {
      request_id: randomUUID(),
      email_prefix: "denied",
      email_suffix: "example.test",
    },
    403,
  );
  const create = {
    request_id: randomUUID(),
    email_prefix: "created",
    email_suffix: "example.test",
    generate_count: 2,
  };
  const created = await Promise.all([
    request(A + "/user/generate", 1, create),
    request(A + "/user/generate", 1, create),
  ]);
  assert.deepEqual(
    created.map((response) => response.status).sort(),
    [200, 201],
  );
  const payloads = await Promise.all(
      created.map(
        async (response) =>
          (await response.json()) as ApiEnvelope<GeneratedUsers>,
      ),
    ),
    initial = required(
      payloads.find((value) => value.data.credentials_available),
    ).data;
  assert.equal(
    payloads.filter((value) => value.data.credentials_available).length,
    1,
  );
  assert.equal(initial.users.length, 2);
  for (const user of initial.users) {
    assert.equal(user.password, user.email);
    const row = await one<{ password: string; plan_id: number | null }>(
      "SELECT password,plan_id FROM v2_user WHERE id=?",
      user.id,
    );
    assert.match(required(row).password, /^\$argon2id\$/);
    assert.equal(required(row).plan_id, null);
  }
  const replay = await api<GeneratedUsers>(A + "/user/generate", 1, create);
  assert.equal(replay.credentials_available, false);
  assert.equal(required(replay.users[0]).password, undefined);
  await api<GeneratedUsers>(
    A + "/user/generate",
    1,
    { ...create, email_prefix: "changed" },
    409,
  );
  await api<GeneratedUsers>(
    A + "/user/generate",
    1,
    { email_prefix: "conflict_2", email_suffix: "example.test" },
    201,
  );
  const duplicate = {
    request_id: randomUUID(),
    email_prefix: "conflict",
    email_suffix: "example.test",
    generate_count: 2,
  };
  await api<GeneratedUsers>(A + "/user/generate", 1, duplicate, 409);
  assert.equal(
    await one<{ id: number }>(
      "SELECT id FROM v2_user WHERE email='conflict_1@example.test'",
    ),
    null,
  );
  assert.equal(
    await one<{ id: string }>(
      "SELECT id FROM admin_user_operation WHERE id=?",
      duplicate.request_id,
    ),
    null,
  );
  await api<GeneratedUsers>(
    A + "/user/generate",
    1,
    { ...create, request_id: randomUUID(), generate_count: 501 },
    422,
  );
  const small = await api<GeneratedUsers>(
    A + "/user/generate",
    1,
    { email_prefix: "a", email_suffix: "b.co" },
    201,
  );
  await api<{ auth_data: string; is_admin: boolean }>(
    "/api/v1/passport/auth/login",
    0,
    {
      email: required(small.users[0]).email,
      password: "a@b.co",
    },
  );
  const expiry = now() + 86400 * 20;
  const generated = await request(A + "/user/generate", 1, {
    email_suffix: "csv.test",
    generate_count: 2,
    password: "Custom-initial123",
    download_csv: true,
    plan_id: 1,
    expired_at: expiry,
  });
  assert.equal(generated.status, 201);
  const initialCsv = await generated.text();
  assert.match(
    initialCsv,
    /^"账号","密码","过期时间","UUID","创建时间","订阅地址"/,
  );
  const lines = initialCsv.trimEnd().split("\r\n").slice(1);
  assert.equal(lines.length, 2);
  for (const line of lines) {
    const email = required(required(line.match(/^"([^"]+@csv\.test)",/))[1]);
    assert.ok(line.includes(',"Custom-initial123",'));
    const row = await one<{
      plan_id: number | null;
      expired_at: number | null;
      next_reset_at: number | null;
    }>(
      "SELECT plan_id,expired_at,next_reset_at FROM v2_user WHERE email=?",
      email,
    );
    assert.equal(required(row).plan_id, 1);
    assert.equal(required(row).expired_at, expiry);
    assert.ok(required(required(row).next_reset_at) > now());
  }
  const active = await one<{ active_count: string | null }>(
    "SELECT active_count FROM plan_capacity_usage WHERE plan_id=1",
  );
  await run(
    "UPDATE v2_plan SET capacity_limit=? WHERE id=1",
    required(required(active).active_count) + 1,
  );
  await api<GeneratedUsers>(
    A + "/user/generate",
    1,
    {
      email_prefix: "limit",
      email_suffix: "cap.test",
      generate_count: 2,
      plan_id: 1,
    },
    409,
  );
  assert.equal(
    await one<{ id: number }>(
      "SELECT id FROM v2_user WHERE email LIKE '%@cap.test'",
    ),
    null,
  );
  await run("UPDATE v2_plan SET capacity_limit=NULL WHERE id=1");
  const logged = await api<{ auth_data: string; is_admin: boolean }>(
    "/api/v1/passport/auth/login",
    0,
    {
      email: required(initial.users[0]).email,
      password: required(initial.users[0]).password,
    },
  );
  assert.ok(logged.auth_data);
  assert.equal(
    (
      await request(A + "/user/detail?id=" + required(initial.users[0]).id, 1)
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
  await api<import("@xboard/contracts").UserOperationResult>(
    A + "/user/batchUpdate",
    1,
    batch,
    409,
  );
  assert.equal(
    required(
      await one<{ banned: number }>("SELECT banned FROM v2_user WHERE id=3"),
    ).banned,
    0,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM sessions WHERE user_id=3",
      ),
    ).n,
    1,
  );
  required(batch.users[1]).config_version = (await detail(4)).config_version;
  const banned = await Promise.all([
    api<import("@xboard/contracts").UserOperationResult>(
      A + "/user/batchUpdate",
      1,
      batch,
    ),
    api<import("@xboard/contracts").UserOperationResult>(
      A + "/user/batchUpdate",
      1,
      batch,
    ),
  ]);
  assert.equal(banned.filter((value) => value.replayed).length, 1);
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM sessions WHERE user_id IN(3,4)",
      ),
    ).n,
    0,
  );
  await api<import("@xboard/contracts").UserOperationResult>(
    A + "/user/batchUpdate",
    1,
    {
      ...batch,
      request_id: randomUUID(),
      users: [{ id: 1, config_version: 1 }],
    },
    409,
  );
  await api<import("@xboard/contracts").UserOperationResult>(
    A + "/user/batchUpdate",
    1,
    {
      request_id: randomUUID(),
      users: await Promise.all(
        [3, 4].map(async (id) => ({
          id,
          config_version: (await detail(id)).config_version,
        })),
      ),
      banned: false,
      note: "Restore both bounded accounts",
    },
  );
  console.log(
    "✓ batch CAS is all-or-nothing, concurrent idempotency and admin protection",
  );

  const editable = await detail(12);
  const userEdit = {
    id: 12,
    config_version: editable.config_version,
    email: editable.email,
    remarks: "Review this account",
  };
  await api(A + "/user/update", 2, userEdit, 403);
  await api(A + "/user/update", 1, { ...userEdit, id: 1 }, 409);
  await api(A + "/user/update", 1, userEdit);
  assert.equal((await detail(12)).remarks, userEdit.remarks);
  assert.equal((await request(U + "/info", 12)).status, 200);
  assert.equal(
    "remarks" in
      (await api<import("@xboard/api-client").UserProfile>(U + "/info", 12)),
    false,
  );
  await api(A + "/user/update", 1, userEdit, 409);
  const edited = {
    ...userEdit,
    config_version: (await detail(12)).config_version,
  };
  await api(
    A + "/user/update",
    1,
    { ...edited, email: (await detail(1)).email },
    409,
  );
  assert.equal((await request(U + "/info", 12)).status, 200);
  await api(A + "/user/update", 1, {
    ...edited,
    email: " Renamed@Example.Test ",
  });
  assert.equal((await detail(12)).email, "renamed@example.test");
  assert.equal((await request(U + "/info", 12)).status, 401);
  const filtered = await api<{ items: AdminUser[]; total: number }>(
    A +
      "/user/fetch?filters=" +
      encodeURIComponent(
        JSON.stringify([
          { field: "remarks", operator: "contains", value: "REVIEW" },
        ]),
      ),
    1,
  );
  assert.deepEqual(
    filtered.items.map((row) => row.id),
    [12],
  );
  await grant(5);
  const original = await one<{ uuid: string; token: string }>(
    "SELECT uuid,token FROM v2_user WHERE id=5",
  );
  const urlFor = (uid: number, actor = 1) =>
    request(A + "/user/subscriptionUrl?id=" + uid, actor);
  assert.equal((await urlFor(5, 2)).status, 403);
  assert.match(
    required((await urlFor(5)).headers.get("cache-control")),
    /no-store/,
  );
  assert.equal(
    ((await (await urlFor(5)).json()) as ApiEnvelope<string>).data,
    "https://api.test/s/" + required(original).token,
  );
  const reset = {
    id: 5,
    config_version: (await detail(5)).config_version,
    request_id: randomUUID(),
    note: "Rotate compromised subscription",
  };
  await api(A + "/user/resetSubscription", 1, reset);
  const rotated = await one<{ uuid: string; token: string }>(
    "SELECT uuid,token FROM v2_user WHERE id=5",
  );
  assert.equal(
    ((await (await urlFor(5)).json()) as ApiEnvelope<string>).data,
    "https://api.test/s/" + required(rotated).token,
  );
  assert.notEqual(required(rotated).uuid, required(original).uuid);
  assert.notEqual(required(rotated).token, required(original).token);
  await api(A + "/user/resetSubscription", 1, reset);
  assert.deepEqual(
    await one<{ uuid: string; token: string }>(
      "SELECT uuid,token FROM v2_user WHERE id=5",
    ),
    rotated,
  );
  assert.equal(
    (
      await request(
        "/api/v1/client/subscribe?token=" + required(original).token,
        0,
      )
    ).status,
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
  assert.equal((await urlFor(5)).status, 404);
  assert.ok(archived.archived_at);
  assert.equal(archived.banned, 1);
  assert.equal(archived.plan_id, null);
  assert.ok(
    (await api<UserServiceEvent[]>(A + "/user/serviceHistory?id=5", 1)).length >
      0,
  );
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
    (
      await request(
        "/api/v1/client/subscribe?token=" + required(rotated).token,
        0,
      )
    ).status,
    403,
  );
  console.log(
    "✓ subscription credential revocation and irreversible archive retain audit/service history",
  );

  await run("UPDATE v2_user SET email='+formula@example.test' WHERE id=6");
  const csv = await request(A + "/user/dumpCSV", 1, { scope: "all" }),
    text = await csv.text();
  assert.equal(csv.status, 200);
  assert.match(text, /"'\+formula@example\.test"/);
  assert.ok(!/password|token|uuid/.test(text));
  assert.ok(text.includes("订阅地址"));
  const selectedCsv = await (
    await request(A + "/user/dumpCSV", 1, { scope: "selected", user_ids: [3] })
  ).text();
  const selectedUser = await one<{ email: string; token: string }>(
    "SELECT email,token FROM v2_user WHERE id=3",
  );
  assert.equal(selectedCsv.trimEnd().split("\r\n").length, 2);
  assert.ok(
    selectedCsv.includes(required(selectedUser).email) &&
      selectedCsv.includes("/s/" + required(selectedUser).token),
  );
  const filteredCsv = await (
    await request(A + "/user/dumpCSV", 1, {
      scope: "filtered",
      search: "@csv.test",
    })
  ).text();
  assert.equal(filteredCsv.trimEnd().split("\r\n").length, 3);
  assert.ok(!filteredCsv.includes(required(selectedUser).email));
  assert.equal(csv.headers.get("cache-control"), "private, no-store");
  await api(A + "/server/manage/save", 1, {
    name: "Ranking node",
    type: "vmess",
    host: "127.0.0.1",
    port: 10001,
    server_port: 10001,
    group_ids: [1],
  });
  const node = required(
    await one<{ id: number }>(
      "SELECT id FROM v2_server WHERE name='Ranking node'",
    ),
  ).id;
  const day = Math.floor(now() / 86400) * 86400,
    date = new Date(day * 1000).toISOString().slice(0, 10);
  await run(
    "INSERT INTO user_traffic_daily(user_id,node_id,day,u,d,raw_u,raw_d) VALUES(2,?,?,10,20,5,10),(6,?,?,40,50,20,25)",
    node,
    day,
    node,
    day,
  );
  const recordsUrl = A + "/stat/getStatUser?user_id=2&page_size=1";
  assert.deepEqual(await api(recordsUrl, 1), {
    items: [
      { record_at: day, server_rate: 1, raw_u: 5, raw_d: 10, u: 10, d: 20 },
    ],
    total: 1,
  });
  assert.deepEqual(await api(recordsUrl + "&page=2", 1), {
    items: [],
    total: 1,
  });
  await api(recordsUrl, 2, undefined, 403);
  await api(recordsUrl + "&page=0", 1, undefined, 422);
  const rank = await api<import("@xboard/contracts").TrafficStatistics>(
    A + `/stat/ranking?start=${date}&end=${date}&kind=user`,
    1,
  );
  assert.deepEqual(
    rank.rows.map((row) => row.id),
    [6, 2],
  );
  assert.equal(required(rank.days[0]).u, 50);
  const nodes = await api<import("@xboard/contracts").TrafficStatistics>(
    A + `/stat/ranking?start=${date}&end=${date}&kind=node`,
    1,
  );
  assert.equal(required(nodes.rows[0]).total, 120);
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
  console.log("✓ scoped formula-safe CSV and date-filtered user/node rankings");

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
  ] as const)
    await api(path, uid, body, 404);
  assert.equal(
    await one("SELECT name FROM sqlite_schema WHERE name='mail_outbox'"),
    null,
  );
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
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM admin_user_operation_item WHERE user_id=11",
      ),
    ).n,
    1,
  );
  console.log(
    "✓ competing identity updates retain compare-and-swap protection",
  );

  if (process.argv.includes("--browser")) {
    const { chromium, expect } = await import("@playwright/test"),
      errors: string[] = [];
    server = await serveWorker({
      worker: () => h.mf,

      onError: (error) => errors.push(String(error)),
    });
    browser = await chromium.launch(browserOptions);
    const context = await browser.newContext();
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === required(server).origin
        ? route.continue()
        : route.abort(),
    );
    await context.addCookies([
      {
        name: "xboard_session",
        value: required(h.tokens[0]),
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
    await page.getByLabel("邮箱帐号").fill("browser-created");
    await page.getByLabel("邮箱域", { exact: true }).fill("example.test");
    await page.getByRole("button", { name: "确认", exact: true }).click();
    await expect(page.getByText("生成成功", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "创建用户", exact: true }).click();
    await page.getByLabel("邮箱域", { exact: true }).fill("browser-batch.test");
    await page.getByLabel("生成数量").fill("2");
    await page.getByLabel("导出为 CSV 文件").check();
    const createdFile = page.waitForEvent("download");
    await page.getByRole("button", { name: "确认", exact: true }).click();
    const batchDownload = await createdFile;
    assert.equal(await batchDownload.failure(), null);
    assert.match(batchDownload.suggestedFilename(), /\.csv$/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const rowMenu = page.getByRole("button", {
      name: "操作 browser-created@example.test",
      exact: true,
    });
    await rowMenu.click();
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    assert.equal(
      required(await page.getByRole("dialog").boundingBox()).width,
      448,
    );
    await page.getByLabel("备注", { exact: true }).fill("Browser remark");
    await page.getByRole("button", { name: "提交", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await rowMenu.click();
    await page
      .getByRole("button", { name: "TA的流量记录", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toContainText("暂无记录");
    assert.equal(
      required(await page.getByRole("dialog").boundingBox()).width,
      700,
    );
    const recordSize = page.getByRole("dialog").getByLabel("每页显示");
    await expect(recordSize).toHaveValue("20");
    assert.deepEqual(await recordSize.getByRole("option").allTextContents(), [
      "10",
      "20",
      "30",
      "40",
      "50",
    ]);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(
        async () =>
          required(await page.getByRole("dialog").boundingBox()).width,
      )
      .toBe(390);
    await page.keyboard.press("Escape");
    await rowMenu.click();
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    const mobileSheet = await page.getByRole("dialog").boundingBox();
    assert.equal(required(mobileSheet).width, 292.5);
    assert.equal(required(mobileSheet).x + required(mobileSheet).width, 390);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.keyboard.press("Escape");
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: server.origin,
    });
    await rowMenu.click();
    await page
      .getByRole("button", { name: "复制订阅URL", exact: true })
      .click();
    await expect(page.getByText("复制成功", { exact: true })).toBeVisible();
    const copiedSubscription = new URL(
      await page.evaluate(() => navigator.clipboard.readText()),
    );
    assert.equal(copiedSubscription.origin, server.origin);
    assert.match(copiedSubscription.pathname, /^\/s\/[a-f0-9]+$/);
    await rowMenu.click();
    await page
      .getByRole("button", { name: "重置UUID及订阅URL", exact: true })
      .click();
    await page
      .getByLabel("操作原因（至少 5 字）")
      .fill("Browser credential rotation");
    await page.getByRole("button", { name: "确认重置", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByLabel("选择 browser-created@example.test").check();
    await page.getByRole("button", { name: "操作", exact: true }).click();
    const listFile = page.waitForEvent("download");
    await page.getByRole("button", { name: /导出 CSV/ }).click();
    assert.equal(await (await listFile).failure(), null);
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
    ).toContainText("封禁");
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
      new URL(route.request().url()).origin === required(server).origin
        ? route.continue()
        : route.abort(),
    );
    await userContext.addCookies([
      {
        name: "xboard_session",
        value: required(h.tokens[1]),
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
