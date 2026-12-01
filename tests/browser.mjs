import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare, Log, LogLevel } from "miniflare";
import { chromium, expect } from "@playwright/test";
import { statements } from "./sql.mjs";
import { serveWorker, createAssets } from "./worker-server.mjs";
import {
  initSync,
  hash_password,
} from "../packages/wasm/generated/xboard_wasm.js";

// Full administrator-assigned service journey against the unified built Worker/assets/WASM and private
// temporary D1/KV. No shared development database or real outbound provider.
const root = fileURLToPath(new URL("../", import.meta.url));
const temp = await mkdtemp(join(tmpdir(), "xboard-browser-"));
const build = join(root, "build/worker"),
  artifacts = join(root, "build/browser");
const password = randomBytes(24).toString("base64url"),
  suffix = randomUUID().slice(0, 8);
const adminEmail = `browser-admin-${suffix}@example.test`,
  userEmail = `browser-user-${suffix}@example.test`;
const servers = [],
  pages = [],
  errors = [],
  external = [];
let mf, browser, db, cleanupPromise;
const startedAt = performance.now();
let phase = "initializing";
function report(message) {
  phase = message;
  console.log("Browser: " + message);
}
function cleanup() {
  return (cleanupPromise ??= (async () => {
    try {
      await browser?.close();
      await Promise.all(servers.map((server) => server.close()));
      await mf?.dispose();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  })());
}
for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
])
  process.once(signal, () => {
    console.error(
      `Browser received ${signal} after ${((performance.now() - startedAt) / 1000).toFixed(1)}s at ${phase}`,
    );
    void cleanup().finally(() => process.exit(code));
  });
async function createPage(context) {
  const page = await context.newPage();
  pages.push(page);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeBinding("__reportCsp", (_source, value) =>
    errors.push("CSP: " + JSON.stringify(value)),
  );
  await page.addInitScript(() =>
    document.addEventListener("securitypolicyviolation", (event) => {
      void window.__reportCsp({
        directive: event.violatedDirective,
        uri: event.blockedURI,
        source: event.sourceFile,
      });
    }),
  );
  return page;
}
const nav = async (page, label) => {
  const sidebar = page.locator(".sidebar");
  if (await sidebar.evaluate((element) => element.inert))
    await page.getByRole("button", { name: "打开菜单", exact: true }).click();
  const link = sidebar.getByRole("link", {
    name: label,
    exact: true,
    includeHidden: true,
  });
  const group = sidebar.locator(".nav-group").filter({
    has: page.getByRole("link", {
      name: label,
      exact: true,
      includeHidden: true,
    }),
  });
  const toggle = group.locator(":scope > .nav-group-toggle");
  if (
    (await toggle.count()) &&
    (await toggle.getAttribute("aria-expanded")) === "false"
  )
    await toggle.click();
  await link.click();
};
const logout = async (page) => {
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
};
async function noOverflow(page) {
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  if (await page.getByRole("dialog").isVisible())
    await expect
      .poll(() =>
        page
          .getByRole("dialog")
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
      )
      .toBe(true);
}
async function login(page, origin, email) {
  await page.goto(origin);
  await page.getByLabel("邮箱地址", { exact: true }).fill(email);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "账户菜单", exact: true }),
  ).toBeVisible();
}
try {
  await mkdir(artifacts, { recursive: true });
  const workerServer = await serveWorker({
    worker: () => mf,
    onError: (error) => errors.push(String(error)),
  });
  servers.push(workerServer);
  const userOrigin = workerServer.origin,
    adminOrigin = workerServer.origin;
  const files = (await readdir(build)).filter((name) =>
      /\.(?:js|mjs|wasm)$/.test(name),
    ),
    entry = files.find((name) => /^index\.m?js$/.test(name));
  assert.ok(entry, "Build the project before running browser tests");
  mf = new Miniflare({
    log: new Log(LogLevel.ERROR),
    modulesRoot: build,
    modules: [
      { type: "ESModule", path: join(build, entry) },
      ...files
        .filter((name) => name !== entry)
        .map((name) => ({
          type: name.endsWith(".wasm") ? "CompiledWasm" : "ESModule",
          path: join(build, name),
        })),
    ],
    compatibilityDate: "2026-11-17",
    serviceBindings: { ASSETS: await createAssets() },
    d1Databases: ["DB"],
    kvNamespaces: ["CACHE"],
    d1Persist: join(temp, "d1"),
    kvPersist: join(temp, "kv"),
    bindings: {
      ENVIRONMENT: "development",
    },
    outboundService: (request) => {
      external.push(request.url);
      throw new Error("Browser forbids outbound provider calls");
    },
  });
  db = await mf.getD1Database("DB");
  const run = (sql, ...args) =>
    db
      .prepare(sql)
      .bind(...args)
      .run();
  const first = (sql, ...args) =>
    db
      .prepare(sql)
      .bind(...args)
      .first();
  for (const migration of (
    await readdir(join(root, "packages/database/migrations"))
  )
    .filter((name) => name.endsWith(".sql"))
    .sort())
    await db.batch(
      statements(
        await readFile(
          join(root, "packages/database/migrations", migration),
          "utf8",
        ),
      ).map((sql) => db.prepare(sql)),
    );
  initSync({
    module: await readFile(
      join(root, "packages/wasm/generated/xboard_wasm_bg.wasm"),
    ),
  });
  await run(
    "INSERT INTO v2_user(email,password,uuid,token,is_admin) VALUES(?,?,?,?,1)",
    adminEmail,
    hash_password(password, randomBytes(16)),
    randomUUID(),
    randomBytes(32).toString("hex"),
  );
  const secret = randomBytes(32).toString("hex");
  await run(
    "INSERT INTO sessions(token_hash,user_id,user_agent,created_at,expires_at) SELECT ?,id,'Browser fixture',unixepoch(),unixepoch()+3600 FROM v2_user WHERE email=?",
    createHash("sha256").update(secret).digest("hex"),
    adminEmail,
  );
  const internal = async (path, data, expected = 200, bearer = secret) => {
    const response = await mf.dispatchFetch("http://api.test" + path, {
      method: data === undefined ? "GET" : "POST",
      headers: {
        authorization: "Bearer " + bearer,
        "content-type": "application/json",
        "cf-connecting-ip": "192.0.2.71",
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    const value = await response.json();
    assert.equal(response.status, expected, JSON.stringify(value));
    return value.data;
  };
  browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ??
      ["/usr/bin/chromium", "/usr/bin/chromium-browser"].find(existsSync),
    args: ["--no-sandbox"],
  });
  const adminContext = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    }),
    userContext = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
  for (const context of [adminContext, userContext])
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (![userOrigin, adminOrigin].includes(url.origin)) {
        external.push(url.origin);
        return route.abort();
      }
      return route.continue();
    });
  const admin = await createPage(adminContext),
    user = await createPage(userContext);
  for (const origin of [adminOrigin + "/admin/", userOrigin]) {
    const response = await fetch(origin);
    assert.match(
      response.headers.get("content-security-policy") ?? "",
      /script-src 'self' 'wasm-unsafe-eval'/,
    );
    await response.arrayBuffer();
  }
  await login(admin, adminOrigin + "/admin/", adminEmail);
  await nav(admin, "用户管理");
  const usersLink = admin.getByRole("link", { name: "用户管理", exact: true });
  await expect(usersLink).toHaveAttribute("href", "/admin/users");
  await expect(admin.locator("a.brand")).toHaveAttribute("href", "/admin/");
  await nav(admin, "用户管理");
  await expect(admin).toHaveURL(adminOrigin + "/admin/users");
  await nav(admin, "节点管理");
  await admin.goBack();
  await expect(admin).toHaveURL(adminOrigin + "/admin/users");
  await expect(
    admin.getByRole("heading", { name: "用户管理", exact: true }),
  ).toBeVisible();
  await admin.goForward();
  await expect(admin).toHaveURL(adminOrigin + "/admin/servers");
  await admin.reload();
  await expect(
    admin.getByRole("heading", { name: "节点管理", exact: true }),
  ).toBeVisible();
  const usersGroup = admin.getByRole("button", {
    name: "用户管理",
    exact: true,
  });
  if ((await usersGroup.getAttribute("aria-expanded")) === "false")
    await usersGroup.click();
  const [newTab] = await Promise.all([
    adminContext.waitForEvent("page"),
    usersLink.click({ modifiers: ["Control"] }),
  ]);
  newTab.on("pageerror", (error) => errors.push(error.message));
  await expect(newTab).toHaveURL(adminOrigin + "/admin/users");
  await expect(
    newTab.getByRole("heading", { name: "用户管理", exact: true }),
  ).toBeVisible();
  await newTab.close();
  await admin.goto(adminOrigin + "/admin/users/");
  await expect(
    admin.getByRole("heading", { name: "用户管理", exact: true }),
  ).toBeVisible();
  await nav(admin, "仪表盘");
  for (const name of ["订单管理", "支付处理", "优惠券", "佣金提现"])
    await expect(admin.getByRole("link", { name, exact: true })).toHaveCount(0);
  await expect(admin.getByText("累计实收", { exact: true })).toHaveCount(0);
  await nav(admin, "系统设置");
  await expect(admin.getByLabel("服务模式", { exact: true })).toHaveCount(0);
  await expect(
    admin.getByLabel("邀请佣金比例（%）", { exact: true }),
  ).toHaveCount(0);
  await expect(
    admin.getByLabel("注册必须提供有效邀请码", { exact: true }),
  ).toHaveCount(0);
  await expect(
    admin.getByRole("heading", { name: "支付状态", exact: true }),
  ).toHaveCount(0);
  await nav(admin, "权限分组");
  await admin.getByRole("button", { name: "创建分组", exact: true }).click();
  await admin.getByLabel("分组名称", { exact: true }).fill("Service group");
  await admin.getByRole("button", { name: "保存分组", exact: true }).click();
  await expect(
    admin.getByRole("cell", { name: "Service group", exact: true }),
  ).toBeVisible();
  await nav(admin, "套餐管理");
  await admin.getByRole("button", { name: "创建套餐", exact: true }).click();
  await admin.getByLabel("套餐名称", { exact: true }).fill("Assigned plan");
  await admin
    .getByLabel("权限分组", { exact: true })
    .selectOption({ label: "Service group" });
  await admin.getByLabel("套餐流量（GiB）", { exact: true }).fill("10");
  await admin.getByLabel("流量重置", { exact: true }).selectOption("monthly");
  await admin.getByLabel("套餐名额上限", { exact: true }).fill("1");
  await expect(
    admin.getByLabel("周期价格（JSON）", { exact: true }),
  ).toHaveCount(0);
  await expect(
    admin.getByLabel("允许使用续费码延长权益", { exact: true }),
  ).toBeChecked();
  await admin.getByRole("button", { name: "保存套餐", exact: true }).click();
  await expect(admin.getByRole("dialog")).toBeHidden();
  const plan = await first("SELECT * FROM v2_plan WHERE name='Assigned plan'");
  assert.equal(plan.renew, 1);
  await nav(admin, "节点管理");
  await admin.getByRole("button", { name: "创建节点", exact: true }).click();
  await admin.getByLabel("节点名称", { exact: true }).fill("Service TLS node");
  await admin
    .getByLabel("连接地址", { exact: true })
    .fill("service-node.example.test");
  await admin.getByLabel("Service group", { exact: true }).check();
  await admin.getByRole("button", { name: "保存节点", exact: true }).click();
  await expect(admin.getByRole("dialog")).toBeHidden();
  await user.goto(userOrigin);
  await user.getByRole("button", { name: "创建账户", exact: true }).click();
  await expect(user.locator('input[name="invite"]')).toHaveCount(0);
  await expect(user.getByText(/注册成功赠送/)).toHaveCount(0);
  await user.getByLabel("邮箱地址", { exact: true }).fill(userEmail);
  await user.getByLabel("密码", { exact: true }).fill(password);
  await user.getByLabel("确认密码", { exact: true }).fill(password);
  await user.getByRole("button", { name: "创建账户", exact: true }).click();
  await expect(
    user.getByText("注册成功，请使用新账户登录。", { exact: true }),
  ).toBeVisible();
  await user.getByRole("button", { name: "登录", exact: true }).click();
  await expect(
    user.getByRole("link", { name: "仪表盘", exact: true }),
  ).toBeVisible();
  const switched = await createPage(userContext);
  await switched.goto(userOrigin + "/admin/users");
  await expect(
    switched.getByRole("heading", { name: "需要管理员权限", exact: true }),
  ).toBeVisible();
  const deniedApi = await userContext.request.get(
    userOrigin + "/api/v2/admin/user/fetch",
  );
  assert.equal(deniedApi.status(), 403);
  await switched
    .getByRole("button", { name: "使用其他账户登录", exact: true })
    .click();
  await expect(user.getByLabel("邮箱地址", { exact: true })).toBeVisible();
  await login(switched, userOrigin + "/admin/users", adminEmail);
  await expect(
    user.getByRole("link", { name: "仪表盘", exact: true }),
  ).toBeVisible();
  await expect(user.locator(".account-email")).toHaveText(adminEmail);
  await logout(switched);
  await expect(user.getByLabel("邮箱地址", { exact: true })).toBeVisible();
  await login(user, userOrigin, userEmail);
  await expect(
    switched.getByRole("heading", { name: "需要管理员权限", exact: true }),
  ).toBeVisible();
  const sharedCookies = (await userContext.cookies(userOrigin)).filter(
    (cookie) => cookie.name === "xboard_session",
  );
  assert.equal(sharedCookies.length, 1);
  assert.equal(sharedCookies[0].httpOnly, true);
  assert.equal(sharedCookies[0].path, "/");
  await switched.close();
  pages.splice(pages.indexOf(switched), 1);
  report(
    "single-origin /admin deep links, refresh/history/new tab, shared HttpOnly session and ordinary-user access denial passed",
  );
  const account = await first("SELECT * FROM v2_user WHERE email=?", userEmail);
  assert.equal(account.plan_id, null);
  for (const name of ["购买套餐", "我的订单", "我的钱包", "邀请好友"])
    await expect(user.getByRole("link", { name, exact: true })).toHaveCount(0);
  await expect(user.getByText("账户余额", { exact: true })).toHaveCount(0);
  await nav(user, "兑换续费");
  await expect(user.getByText(/尚未分配套餐/)).toBeVisible();
  await expect(user.getByLabel("续费码", { exact: true })).toBeDisabled();
  await user.goto(userOrigin + "/plans");
  await expect(
    user.getByRole("button", { name: "查看使用指南", exact: true }).first(),
  ).toBeVisible();
  await expect(
    user.getByRole("heading", { name: "购买套餐", exact: true }),
  ).toHaveCount(0);
  await nav(admin, "用户管理");
  await expect(
    admin.getByRole("columnheader", { name: "余额", exact: true }),
  ).toHaveCount(0);
  const userRow = () => admin.getByRole("row").filter({ hasText: userEmail });
  await expect(userRow().locator(".admin-row-actions")).toBeHidden();
  await userRow()
    .getByRole("button", { name: `操作 ${userEmail}`, exact: true })
    .click();
  const userActions = userRow().locator(".admin-row-actions");
  await expect(userActions).toBeVisible();
  assert.equal(
    await userActions.evaluate((menu) => {
      const items = [...menu.querySelectorAll(".button")].map((item) =>
        item.getBoundingClientRect(),
      );
      return (
        items.length >= 3 &&
        menu.scrollWidth <= menu.clientWidth &&
        items.every(
          (item, index) =>
            index === 0 ||
            (Math.abs(item.left - items[index - 1].left) < 1 &&
              item.top >= items[index - 1].bottom),
        )
      );
    }),
    true,
    "User actions must stack vertically without inheriting table nowrap overflow",
  );
  await userRow()
    .getByRole("button", { name: "分配套餐 / 权益", exact: true })
    .click();
  await admin
    .getByLabel("权益所属套餐", { exact: true })
    .selectOption(String(plan.id));
  await admin
    .getByRole("button", { name: "使用套餐默认值", exact: true })
    .click();
  await admin.getByLabel("权益流量额度（GiB）", { exact: true }).fill("12.5");
  await admin.getByLabel("权益速率上限（Mbps）", { exact: true }).fill("77");
  await admin.getByLabel("权益在线设备额度", { exact: true }).fill("4");
  const initialExpiry = Math.floor(Date.now() / 1000) + 3 * 86400;
  await admin
    .getByLabel("权益到期时间（UTC）", { exact: true })
    .fill(new Date(initialExpiry * 1000).toISOString().slice(0, 19));
  await admin
    .getByLabel("权益调整原因", { exact: true })
    .fill("Browser initial assigned service");
  await admin
    .getByRole("button", { name: "核对权益调整", exact: true })
    .click();
  await admin
    .getByLabel("我已核对，确认应用本次权益调整", { exact: true })
    .check();
  await admin
    .getByRole("button", { name: "确认保存权益", exact: true })
    .click();
  await expect(
    admin.getByText("权益调整已生效，操作原因与调整前后状态已记录。", {
      exact: true,
    }),
  ).toBeVisible();
  await admin.getByRole("button", { name: "关闭", exact: true }).click();
  await run("UPDATE v2_user SET u=1048576,d=2097152 WHERE id=?", account.id);
  const assigned = await first("SELECT * FROM v2_user WHERE id=?", account.id);
  assert.equal(assigned.plan_id, plan.id);
  assert.equal(assigned.transfer_enable, 12.5 * 1024 ** 3);
  assert.equal(assigned.expired_at, initialExpiry);
  const occupiedPlan = (await internal("/api/v2/admin/plan/fetch")).find(
    (item) => item.id === plan.id,
  );
  assert.ok(occupiedPlan);
  assert.equal(occupiedPlan.active_count, 1);
  assert.equal(occupiedPlan.remaining_capacity, 0);
  assert.equal(occupiedPlan.is_full, true);
  for (const removed of [
    "prices",
    "sell",
    "show",
    "reserved_count",
    "available_periods",
  ])
    assert.equal(removed in occupiedPlan, false);
  await user.goto(userOrigin);
  await expect(
    user.getByRole("heading", { name: "Assigned plan", exact: true }),
  ).toBeVisible();
  await nav(user, "我的订阅");
  await user.getByRole("button", { name: "生成预览", exact: true }).click();
  await expect(user.getByText("1 条可用线路", { exact: true })).toBeVisible();
  report(
    "service navigation, registration, rights templates, manual grant and WASM subscription passed",
  );

  const generate = async (name, options = {}) => {
    await nav(admin, "续费码管理");
    await admin
      .getByRole("button", { name: "生成续费码", exact: true })
      .click();
    const dialog = admin.getByRole("dialog");
    await dialog.getByLabel("续费码名称", { exact: true }).fill(name);
    await dialog
      .getByLabel("适用套餐", { exact: true })
      .selectOption(String(plan.id));
    await dialog.getByLabel("延长天数", { exact: true }).fill("7");
    await dialog
      .getByLabel("生成数量", { exact: true })
      .fill(String(options.quantity ?? 1));
    await dialog.getByLabel("每码总使用次数", { exact: true }).fill("2");
    await dialog.getByLabel("每人每码使用上限", { exact: true }).fill("2");
    await dialog
      .getByLabel("绑定用户编号（选填）", { exact: true })
      .fill(String(account.id));
    await dialog
      .getByRole("button", { name: "生成续费码", exact: true })
      .click();
    return dialog;
  };
  const generated = await generate("Service renewal");
  await expect(
    generated.getByLabel("生成的续费码", { exact: true }),
  ).toBeVisible();
  const code = (
    await generated.getByLabel("生成的续费码", { exact: true }).inputValue()
  ).trim();
  assert.match(code, /^XB-(?:[A-F0-9]{4}-){7}[A-F0-9]{4}$/);
  const download = admin.waitForEvent("download");
  await generated
    .getByRole("button", { name: "下载续费码", exact: true })
    .click();
  const file = await download;
  assert.equal((await readFile(await file.path(), "utf8")).trim(), code);
  await expect(
    generated.getByRole("button", { name: "完成并关闭", exact: true }),
  ).toBeDisabled();
  await generated
    .getByLabel("我已保存本批续费码，知道关闭后无法恢复明文", { exact: true })
    .check();
  await generated
    .getByRole("button", { name: "完成并关闭", exact: true })
    .click();
  const savedCode = await first(
    "SELECT c.* FROM renewal_code c JOIN renewal_batch b ON b.id=c.batch_id WHERE b.name='Service renewal'",
  );
  assert.ok(savedCode.code_hash);
  assert.equal(JSON.stringify(savedCode).includes(code), false);
  await nav(user, "兑换续费");
  await user.getByLabel("续费码", { exact: true }).fill("0".repeat(32));
  await user.getByRole("button", { name: "核对续费码", exact: true }).click();
  await expect(user.getByRole("alert")).toContainText("无效");
  await user.getByLabel("续费码", { exact: true }).fill(code);
  await user.getByRole("button", { name: "核对续费码", exact: true }).click();
  await expect(
    user.getByRole("button", { name: "确认兑换续费", exact: true }),
  ).toBeEnabled();
  await expect(user.getByText("保留已用流量", { exact: true })).toBeVisible();
  await run(
    "UPDATE v2_user SET config_version=config_version+1,speed_limit=78 WHERE id=?",
    account.id,
  );
  await user.getByRole("button", { name: "确认兑换续费", exact: true }).click();
  await expect(user.getByRole("alert")).toContainText("权益已变化");
  await expect(
    user.getByRole("button", { name: "确认兑换续费", exact: true }),
  ).toHaveCount(0);
  await expect(user.getByLabel("续费码", { exact: true })).toHaveValue(code);
  await user.getByRole("button", { name: "核对续费码", exact: true }).click();
  const requests = [];
  const interruptRedeem = async (route) => {
    requests.push(route.request().postDataJSON());
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    if (requests.length === 1)
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "fixture_lost_response",
            message: "兑换响应中断，请保持原内容重试",
          },
        }),
      });
    else await route.fulfill({ response });
  };
  await user.route("**/api/v1/user/gift-card/redeem", interruptRedeem);
  await user.getByRole("button", { name: "确认兑换续费", exact: true }).click();
  await expect(user.getByRole("alert")).toContainText("兑换响应中断");
  await user.getByRole("button", { name: "确认兑换续费", exact: true }).click();
  await expect(
    user.getByRole("status").filter({ hasText: "续费成功" }),
  ).toBeVisible();
  await user.unroute("**/api/v1/user/gift-card/redeem", interruptRedeem);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].request_id, requests[1].request_id);
  const renewed = await first("SELECT * FROM v2_user WHERE id=?", account.id);
  assert.equal(renewed.expired_at, assigned.expired_at + 7 * 86400);
  assert.equal(renewed.u, assigned.u);
  assert.equal(renewed.d, assigned.d);
  assert.equal(renewed.transfer_enable, assigned.transfer_enable);
  assert.equal(renewed.group_id, assigned.group_id);
  assert.equal(renewed.speed_limit, 78);
  assert.equal(renewed.device_limit, 4);
  assert.equal(renewed.next_reset_at, assigned.next_reset_at);
  assert.equal(renewed.service_generation, assigned.service_generation + 1);
  assert.equal(
    (
      await first(
        "SELECT COUNT(*) AS n FROM renewal_redemption WHERE user_id=?",
        account.id,
      )
    ).n,
    1,
  );
  await user.getByRole("button", { name: "详情", exact: true }).first().click();
  await expect(user.getByRole("dialog")).toContainText("Assigned plan");
  await expect(user.getByRole("dialog")).toContainText("保留用量");
  await user.getByRole("button", { name: "关闭", exact: true }).click();
  await admin.getByRole("button", { name: "全部续费码", exact: true }).click();
  const codeRow = () =>
    admin.getByRole("row").filter({ hasText: "Service renewal" });
  await codeRow()
    .getByRole("button", { name: "使用记录", exact: true })
    .click();
  await expect(admin.getByRole("dialog")).toContainText(userEmail);
  await admin.getByRole("button", { name: "关闭", exact: true }).click();
  await codeRow().getByRole("button", { name: "停用", exact: true }).click();
  await admin.getByRole("button", { name: "确认停用", exact: true }).click();
  await expect(codeRow()).toContainText("已停用");
  await user.getByLabel("续费码", { exact: true }).fill(code);
  await user.getByRole("button", { name: "核对续费码", exact: true }).click();
  await expect(
    user.getByRole("button", { name: "确认兑换续费", exact: true }),
  ).toBeDisabled();
  await expect(user.getByRole("alert")).toContainText("未启用");
  await codeRow().getByRole("button", { name: "启用", exact: true }).click();
  await admin.getByRole("button", { name: "确认启用", exact: true }).click();
  await expect(codeRow()).toContainText("可使用");
  await run(
    "UPDATE v2_user SET expired_at=unixepoch()-10,u=333,d=444,config_version=config_version+1 WHERE id=?",
    account.id,
  );
  await user.reload();
  await user.getByLabel("续费码", { exact: true }).fill(code);
  await user.getByRole("button", { name: "核对续费码", exact: true }).click();
  await expect(
    user.getByText("兑换时清零已用流量", { exact: true }),
  ).toBeVisible();
  await user.getByRole("button", { name: "确认兑换续费", exact: true }).click();
  await expect(
    user.getByRole("status").filter({ hasText: "续费成功" }),
  ).toContainText("已清零");
  const resumed = await first("SELECT * FROM v2_user WHERE id=?", account.id),
    redemption = await first(
      "SELECT * FROM renewal_redemption WHERE user_id=? ORDER BY id DESC LIMIT 1",
      account.id,
    );
  assert.equal(resumed.u + resumed.d, 0);
  assert.equal(resumed.expired_at, redemption.created_at + 7 * 86400);
  assert.equal(resumed.transfer_enable, assigned.transfer_enable);
  assert.equal(redemption.reset_traffic, 1);
  assert.equal(
    (
      await first(
        "SELECT used_count FROM renewal_code WHERE id=?",
        savedCode.id,
      )
    ).used_count,
    2,
  );
  await user.getByLabel("续费码", { exact: true }).fill(code);
  await user.getByRole("button", { name: "核对续费码", exact: true }).click();
  await expect(
    user.getByRole("button", { name: "确认兑换续费", exact: true }),
  ).toBeDisabled();
  report(
    "code generation/download, preview, changed-entitlement conflict, idempotent response retry, history, disable/enable and expired renewal reset passed",
  );

  // A lost generation response cannot recover plaintext; retries must expose
  // the original batch only, and the batch browser must allow safe retirement.
  const generationRequests = [];
  const interruptGenerate = async (route) => {
    generationRequests.push(route.request().postDataJSON());
    const response = await route.fetch();
    assert.equal(response.status(), 201);
    if (generationRequests.length === 1)
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "fixture_lost_generation",
            message: "生成响应中断，请重试",
          },
        }),
      });
    else await route.fulfill({ response });
  };
  await admin.route(
    "**/api/v2/admin/gift-card/generate-codes",
    interruptGenerate,
  );
  const lost = await generate("Managed lost response", { quantity: 2 });
  await expect(lost.getByRole("alert")).toContainText("生成响应中断");
  await lost.getByRole("button", { name: "生成续费码", exact: true }).click();
  await expect(lost.getByRole("alert")).toContainText("服务器不会再次返回明文");
  await expect(lost.getByLabel("生成的续费码", { exact: true })).toHaveCount(0);
  await admin.unroute(
    "**/api/v2/admin/gift-card/generate-codes",
    interruptGenerate,
  );
  assert.equal(
    generationRequests[0].request_id,
    generationRequests[1].request_id,
  );
  const lostBatch = generationRequests[0].request_id;
  assert.equal(
    (
      await first(
        "SELECT COUNT(*) AS n FROM renewal_code WHERE batch_id=?",
        lostBatch,
      )
    ).n,
    2,
  );
  await lost.getByRole("button", { name: "完成并关闭", exact: true }).click();
  await admin.getByRole("button", { name: "生成批次", exact: true }).click();
  await admin
    .getByRole("dialog")
    .getByRole("row")
    .filter({ hasText: "Managed lost response" })
    .getByRole("button", { name: "查看此批次", exact: true })
    .click();
  await expect(
    admin.getByRole("row").filter({ hasText: "Managed lost response" }),
  ).toHaveCount(2);
  await admin.getByRole("button", { name: "停用此批次", exact: true }).click();
  await admin
    .getByRole("button", { name: "确认停用此批次", exact: true })
    .click();
  await expect(
    admin.getByRole("status").filter({ hasText: "该批次已停用" }),
  ).toBeVisible();
  assert.equal(
    (
      await first(
        "SELECT COUNT(*) AS n FROM renewal_code WHERE batch_id=? AND enabled=1",
        lostBatch,
      )
    ).n,
    0,
  );
  // Fill a second page with one transaction and verify filtering restores page 1.
  const many = await internal(
    "/api/v2/admin/gift-card/generate-codes",
    {
      name: "Code pagination",
      plan_id: plan.id,
      days: 1,
      quantity: 51,
      max_uses: 1,
      per_user_limit: 1,
      bound_user_id: null,
      starts_at: null,
      ends_at: null,
      reset_traffic: false,
      request_id: randomUUID(),
    },
    201,
  );
  await admin.getByLabel("批次编号筛选", { exact: true }).fill(many.batch_id);
  await admin.getByRole("button", { name: "筛选批次", exact: true }).click();
  await expect(
    admin.getByRole("row").filter({ hasText: "Code pagination" }),
  ).toHaveCount(50);
  await admin.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(
    admin.getByRole("row").filter({ hasText: "Code pagination" }),
  ).toHaveCount(1);
  await admin.getByRole("button", { name: "上一页", exact: true }).click();
  await admin
    .getByLabel("批次编号筛选", { exact: true })
    .fill(savedCode.batch_id);
  await admin.getByRole("button", { name: "筛选批次", exact: true }).click();
  await expect(codeRow()).toHaveCount(1);
  report(
    "unrecoverable generation response, batch recovery/disable and 50-row pagination passed",
  );

  await nav(admin, "知识库");
  for (const article of [
    {
      title: "连接入门",
      language: "zh-CN",
      content: "复制订阅链接后导入客户端。",
    },
    {
      title: "Connection guide",
      language: "en",
      content: "Copy your subscription URL into the client.",
    },
  ]) {
    await admin.getByRole("button", { name: "创建指南", exact: true }).click();
    await expect(
      admin.getByLabel("语言标签（如 zh-CN、en、ja）", { exact: true }),
    ).toHaveValue("zh-CN");
    await admin.getByLabel("标题", { exact: true }).fill(article.title);
    await admin
      .getByLabel("语言标签（如 zh-CN、en、ja）", { exact: true })
      .fill(article.language);
    await admin.getByLabel("指南正文", { exact: true }).fill(article.content);
    await admin.getByRole("button", { name: "保存指南", exact: true }).click();
    await expect(admin.getByRole("dialog")).toBeHidden();
  }
  const articleRow = admin.getByRole("row").filter({ hasText: "连接入门" });
  await articleRow.getByRole("button", { name: "编辑", exact: true }).click();
  await admin
    .getByLabel("指南正文", { exact: true })
    .fill("复制订阅链接后导入客户端，并检查可用线路。");
  await admin.getByRole("button", { name: "保存指南", exact: true }).click();
  await expect(admin.getByRole("dialog")).toBeHidden();
  assert.equal(
    (await first("SELECT revision FROM v2_knowledge WHERE title='连接入门'"))
      .revision,
    2,
  );
  await nav(user, "使用文档");
  await expect(
    user.getByRole("button", { name: "阅读指南：连接入门", exact: true }),
  ).toBeVisible();
  await user.getByLabel("指南语言", { exact: true }).selectOption("en");
  await expect(
    user.getByRole("button", {
      name: "阅读指南：Connection guide",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    user.getByRole("button", { name: "阅读指南：连接入门", exact: true }),
  ).toHaveCount(0);
  await user
    .getByRole("button", { name: "阅读指南：Connection guide", exact: true })
    .click();
  await expect(user.getByRole("dialog")).toContainText(
    "Copy your subscription URL into the client.",
  );
  await user.getByRole("button", { name: "关闭", exact: true }).click();
  await user.setViewportSize({ width: 390, height: 844 });
  await user.getByLabel("指南语言", { exact: true }).selectOption("zh-CN");
  await expect(
    user.getByRole("button", { name: "阅读指南：连接入门", exact: true }),
  ).toBeVisible();
  await user.getByLabel("指南语言", { exact: true }).selectOption("en");
  await expect(
    user.getByRole("button", {
      name: "阅读指南：Connection guide",
      exact: true,
    }),
  ).toBeVisible();
  await noOverflow(user);
  await user.screenshot({
    path: join(artifacts, "user-knowledge-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });
  await user.setViewportSize({ width: 1440, height: 1000 });
  await nav(admin, "公告管理");
  await admin.getByRole("button", { name: "发布公告", exact: true }).click();
  await admin
    .getByLabel("公告标题", { exact: true })
    .fill("Browser service update");
  await admin
    .getByLabel("公告正文", { exact: true })
    .fill("Service maintenance has completed.");
  await admin.getByRole("button", { name: "保存公告", exact: true }).click();
  await expect(admin.getByRole("dialog")).toBeHidden();
  await nav(user, "公告");
  await expect(
    user.getByText("Browser service update", { exact: true }),
  ).toBeVisible();

  await run("UPDATE v2_user SET u=123,d=456 WHERE id=?", account.id);
  const beforeReset = await first(
    "SELECT * FROM v2_user WHERE id=?",
    account.id,
  );
  await nav(admin, "用户管理");
  await userRow()
    .getByRole("button", { name: `操作 ${userEmail}`, exact: true })
    .click();
  await userRow()
    .getByRole("button", { name: "流量管理", exact: true })
    .click();
  await admin
    .getByRole("button", { name: "人工重置流量", exact: true })
    .click();
  await admin
    .getByLabel("流量重置原因", { exact: true })
    .fill("Browser administrator flow reset");
  await admin
    .getByLabel("我已核对账户，确认清空本周期用量", { exact: true })
    .check();
  await admin
    .getByRole("button", { name: "确认人工重置", exact: true })
    .click();
  await expect(
    admin.getByText("流量已重置，套餐有效期和下次重置时间保持不变。", {
      exact: true,
    }),
  ).toBeVisible();
  await admin.getByRole("button", { name: "关闭", exact: true }).click();
  const afterReset = await first(
    "SELECT * FROM v2_user WHERE id=?",
    account.id,
  );
  assert.equal(afterReset.u + afterReset.d, 0);
  assert.equal(afterReset.expired_at, beforeReset.expired_at);
  assert.equal(afterReset.next_reset_at, beforeReset.next_reset_at);
  await nav(user, "流量明细");
  await expect(user.getByText("管理员重置", { exact: true })).toBeVisible();
  await expect(
    user.getByText("Browser administrator flow reset", { exact: true }),
  ).toHaveCount(0);
  await nav(admin, "后台任务");
  await expect(admin.getByRole("row")).toHaveCount(4);
  await admin
    .getByRole("row")
    .filter({ hasText: "过期记录清理" })
    .getByRole("button", { name: "执行一批", exact: true })
    .click();
  await admin
    .getByRole("button", { name: "确认执行一批", exact: true })
    .click();
  await expect(
    admin.getByRole("status").filter({ hasText: "过期记录清理：本批次完成" }),
  ).toBeVisible();
  report(
    "multilingual guides with edit revision, notices, administrative traffic reset and bounded cleanup passed",
  );

  await nav(user, "我的订阅");
  const credentialsBefore = await first(
    "SELECT token,uuid FROM v2_user WHERE id=?",
    account.id,
  );
  await user.getByRole("button", { name: "重置订阅凭据", exact: true }).click();
  await user.getByRole("button", { name: "确认重置", exact: true }).click();
  await expect(user.getByRole("dialog")).toBeHidden();
  const credentialsAfter = await first(
    "SELECT token,uuid FROM v2_user WHERE id=?",
    account.id,
  );
  assert.notEqual(credentialsAfter.token, credentialsBefore.token);
  assert.notEqual(credentialsAfter.uuid, credentialsBefore.uuid);
  const otherToken = randomBytes(32).toString("hex");
  await run(
    "INSERT INTO sessions(token_hash,user_id,user_agent,created_at,expires_at) VALUES(?,?,'Other test device',unixepoch(),unixepoch()+3600)",
    createHash("sha256").update(otherToken).digest("hex"),
    account.id,
  );
  await nav(user, "个人中心");
  await user.getByRole("button", { name: "撤销其他会话", exact: true }).click();
  await user
    .getByRole("button", { name: "确认撤销其他会话", exact: true })
    .click();
  await expect(user.getByRole("dialog")).toBeHidden();
  assert.equal(
    (
      await first(
        "SELECT COUNT(*) AS n FROM sessions WHERE user_id=?",
        account.id,
      )
    ).n,
    1,
  );
  await expect(user.getByText("当前会话", { exact: true })).toBeVisible();
  const localCode = async (purpose) => {
    let body = "";
    await expect
      .poll(async () => {
        const mail = await first(
          "SELECT o.body FROM mail_outbox o JOIN email_challenge c ON c.id=o.challenge_id WHERE c.email=? AND c.purpose=? AND c.consumed_at IS NULL ORDER BY c.created_at DESC LIMIT 1",
          userEmail,
          purpose,
        );
        body = mail?.body ?? "";
        return /\b\d{12}\b/.test(body);
      })
      .toBe(true);
    return body.match(/\b(\d{12})\b/)[1];
  };
  await user.getByRole("button", { name: "发送验证码", exact: true }).click();
  await user
    .getByLabel("邮箱验证码", { exact: true })
    .fill(await localCode("verify_email"));
  await user.getByRole("button", { name: "验证邮箱", exact: true }).click();
  await expect(
    user.getByText("邮箱验证成功，所有登录会话已撤销。请重新登录。", {
      exact: true,
    }),
  ).toBeVisible();
  await login(user, userOrigin, userEmail);
  await logout(user);
  await user.getByRole("button", { name: "忘记密码？", exact: true }).click();
  await user.getByLabel("邮箱地址", { exact: true }).fill(userEmail);
  await user.getByRole("button", { name: "发送验证码", exact: true }).click();
  const recoveredPassword = randomBytes(24).toString("base64url");
  await user.getByLabel("新密码", { exact: true }).fill(recoveredPassword);
  await user.getByLabel("确认新密码", { exact: true }).fill(recoveredPassword);
  await user
    .getByLabel("邮箱验证码", { exact: true })
    .fill(await localCode("reset_password"));
  await user.getByRole("button", { name: "重置密码", exact: true }).click();
  await expect(
    user.getByText("密码已重置，请使用新密码登录。", { exact: true }),
  ).toBeVisible();
  await user.getByLabel("密码", { exact: true }).fill(recoveredPassword);
  await user.getByRole("button", { name: "登录", exact: true }).click();
  await expect(
    user.getByRole("button", { name: "账户菜单", exact: true }),
  ).toBeVisible();
  await nav(user, "个人中心");
  await user.getByLabel("当前密码", { exact: true }).fill(recoveredPassword);
  await user.getByLabel("新密码", { exact: true }).fill(password);
  await user.getByLabel("确认新密码", { exact: true }).fill(password);
  await user.getByRole("button", { name: "更新密码", exact: true }).click();
  await expect(
    user.getByText("密码已更新，所有登录会话已撤销。请使用新密码重新登录。", {
      exact: true,
    }),
  ).toBeVisible();
  await login(user, userOrigin, userEmail);
  report(
    "subscription credential rotation, session revocation, local email verification/recovery and password change passed",
  );
  await nav(user, "兑换续费");
  await nav(admin, "续费码管理");

  await user.setViewportSize({ width: 390, height: 844 });
  await user.reload();
  await noOverflow(user);
  await user.screenshot({
    path: join(artifacts, "user-renewal-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });
  await user.goto(userOrigin);
  await expect(
    user.getByRole("heading", { name: "Assigned plan", exact: true }),
  ).toBeVisible();
  await noOverflow(user);
  await user.screenshot({
    path: join(artifacts, "user-entitlements-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });
  await admin.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      admin
        .locator(".sidebar")
        .evaluate((element) => element.getBoundingClientRect().right),
    )
    .toBeLessThanOrEqual(0);
  await expect
    .poll(() =>
      admin.locator(".page-header").evaluate((header) => {
        const text = header.firstElementChild.getBoundingClientRect(),
          actions = header
            .querySelector(".page-action")
            .getBoundingClientRect();
        return actions.top >= text.bottom;
      }),
    )
    .toBe(true);
  await noOverflow(admin);
  await admin.screenshot({
    path: join(artifacts, "admin-renewal-codes-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });
  await admin.getByRole("button", { name: "生成续费码", exact: true }).click();
  await noOverflow(admin);
  await expect
    .poll(() =>
      admin
        .getByLabel("开始时间（UTC，选填）", { exact: true })
        .evaluate((input) => input.getBoundingClientRect().width),
    )
    .toBeGreaterThan(240);
  await admin.screenshot({
    path: join(artifacts, "admin-renewal-generate-mobile.png"),
    fullPage: false,
    animations: "disabled",
  });
  await admin.getByRole("button", { name: "关闭", exact: true }).click();
  await admin.setViewportSize({ width: 1440, height: 1000 });
  await nav(admin, "系统设置");
  await admin.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect(
    admin.getByText("系统设置已保存。", { exact: true }),
  ).toBeVisible();
  const configuration = await internal("/api/v2/admin/config/fetch");
  for (const removed of [
    "service_mode",
    "currency",
    "commission_bps",
    "invite_force",
    "try_out_plan_id",
    "stripe_enabled",
  ])
    assert.equal(removed in configuration, false);
  assert.equal((await first("SELECT COUNT(*) AS n FROM mail_outbox")).n, 2);
  assert.deepEqual(errors, [], "No page/CSP/server errors");
  assert.deepEqual(external, [], "No external requests");
  report(
    "390px layouts, production CSP, settings and isolated provider-free renewal flow passed",
  );
  console.log(
    "Screenshots: build/browser. Isolated test state removed on exit.",
  );
} catch (error) {
  for (const [index, page] of pages.entries()) {
    try {
      await page.screenshot({
        path: join(artifacts, `failure-${index}.png`),
        fullPage: true,
        animations: "disabled",
      });
      console.error(
        `Browser page ${index} alerts:`,
        await page.getByRole("alert").allTextContents(),
      );
    } catch {}
  }
  throw error;
} finally {
  await cleanup();
}
