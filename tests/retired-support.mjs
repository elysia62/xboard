import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { harness, A, U, now } from "./harness.mjs";
import { serveWorker, browserOptions } from "./worker-server.mjs";

const deliveries = [];
const h = await harness(
  3,
  {
    ENVIRONMENT: "production",
    MAIL_FROM: "Xboard <mail@example.test>",
    RESEND_API_KEY: "fixture-never-real",
  },
  {
    assets: process.argv.includes("--browser"),
    outboundService: async (request) => {
      assert.equal(request.url, "https://api.resend.com/emails");
      deliveries.push(await request.json());
      return Response.json({ id: randomUUID() });
    },
  },
);
let browser, server;
const { api, request, run, one, grant } = h;
const mailJob = async () => {
  await run("UPDATE job_state SET next_allowed_at=0 WHERE job='mail'");
  return api(A + "/system/jobs/run", 1, { job: "mail" });
};
try {
  for (const table of [
    "v2_ticket",
    "v2_ticket_message",
    "ticket_attachment",
    "v2_mail_template",
  ]) {
    assert.equal(
      await one("SELECT name FROM sqlite_master WHERE name=?", table),
      null,
    );
    await assert.rejects(run("SELECT * FROM " + table), /no such table/);
  }
  for (const [table, column] of [
    ["v2_user", "ticket_attachment_bytes"],
    ["notification_preferences", "ticket_reply"],
  ]) {
    const columns = (
      await h.db.prepare("PRAGMA table_info(" + table + ")").all()
    ).results;
    assert.ok(!columns.some((value) => value.name === column));
  }
  await assert.rejects(
    run(
      "INSERT INTO notification_event(id,user_id,kind) VALUES('unsupported',2,'ticket')",
    ),
    /CHECK constraint/,
  );
  const blocked = [
    [U + "/ticket/fetch", 2],
    [U + "/ticket/detail?id=9101", 2],
    [U + "/ticket/attachment?id=9301", 2],
    [U + "/ticket/save", 2, {}],
    [U + "/ticket/reply", 2, {}],
    [U + "/ticket/close", 2, {}],
    [A + "/ticket/fetch", 1],
    [A + "/ticket/detail?id=9101", 1],
    [A + "/ticket/attachment?id=9301", 1],
    [A + "/ticket/reply", 1, {}],
    [A + "/ticket/close", 1, {}],
    [A + "/mail/template/fetch", 1],
    [A + "/mail/template/preview", 1, {}],
    [A + "/mail/template/save", 1, {}],
    [U + "/getStat", 2],
  ];
  for (const [path, uid, input] of blocked) await api(path, uid, input, 404);
  const overview = await api(A + "/stat/overview", 1);
  assert.ok(!Object.hasOwn(overview, "tickets"));
  const preferences = await api(U + "/notification/preferences");
  assert.ok(!Object.hasOwn(preferences, "ticket_reply"));
  await api(
    U + "/notification/preferences",
    2,
    {
      revision: preferences.revision,
      remind_expire: true,
      remind_traffic: true,
      announcements: false,
      ticket_reply: true,
    },
    422,
  );
  const subscriptionToken = (await one("SELECT token FROM v2_user WHERE id=2"))
    .token;
  const config = await api(
    "/api/v2/client/app/getConfig?token=" + subscriptionToken,
    0,
  );
  assert.ok(!Object.hasOwn(config.features, "enable_ticket_system"));
  await mailJob();
  assert.equal(
    deliveries.length,
    0,
    "A fresh installation must not create unrequested mail work",
  );
  console.log(
    "✓ fresh baseline has no ticket/attachment/template storage or preference; unsupported notification types and retired APIs are rejected",
  );

  await run("UPDATE v2_user SET email_verified_at=unixepoch() WHERE id=3");
  await grant(3, { expired_at: now() + 3600 });
  await run("UPDATE v2_user SET u=1600000 WHERE id=3");
  await run("UPDATE notification_scan SET cursor=0 WHERE id=1");
  await mailJob();
  assert.equal(deliveries.length, 2);
  assert.deepEqual(
    deliveries.map((value) => value.subject).sort(),
    ["套餐即将到期", "套餐流量即将用尽"].sort(),
  );
  for (const delivery of deliveries)
    assert.ok(!delivery.text.includes("OVERRIDE"));
  await api("/api/v1/passport/comm/sendEmailVerify", 0, {
    email: "new-fixed-mail@example.test",
    purpose: "register",
  });
  for (
    let attempt = 0;
    attempt < 50 &&
    !deliveries.some((value) => value.subject === "注册邮箱验证码");
    attempt++
  )
    await new Promise((resolve) => setTimeout(resolve, 20));
  const verification = deliveries.find(
    (value) => value.subject === "注册邮箱验证码",
  );
  assert.ok(verification);
  assert.match(verification.text, /\d{12}/);
  assert.ok(!verification.text.includes("OVERRIDE"));
  assert.deepEqual(
    (await h.db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  const assigned = await api(A + "/user/detail?id=3", 1);
  await api(A + "/user/archive", 1, {
    id: 3,
    config_version: assigned.config_version,
    request_id: randomUUID(),
    note: "Archive while preserving current audit records",
  });
  assert.ok(
    (await one("SELECT archived_at FROM v2_user WHERE id=3")).archived_at,
  );
  assert.equal(
    (await one("SELECT COUNT(*) AS n FROM user_service_change WHERE user_id=3"))
      .n,
    1,
  );
  await assert.rejects(
    run("DELETE FROM user_service_change WHERE user_id=3"),
    /immutable_service_change/,
  );
  console.log(
    "✓ fixed expiry/traffic and identity mail remain functional without template storage; assignment history survives account archival and remains immutable",
  );

  if (process.argv.includes("--browser")) {
    const { chromium, expect } = await import("@playwright/test");
    const errors = [];
    server = await serveWorker({
      worker: () => h.mf,
      allowedOrigin: "https://panel.test",
      onError: (error) => errors.push(String(error)),
    });
    browser = await chromium.launch(browserOptions);
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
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
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(server.origin + "/admin/mail-templates");
    await expect(
      page.getByRole("heading", {
        name: "每一次连接，尽在掌握。",
        exact: true,
      }),
    ).toBeVisible();
    assert.equal(
      await page
        .locator('a[href*="tickets"],a[href*="mail-templates"]')
        .count(),
      0,
    );
    await page.goto(server.origin + "/admin/settings");
    await expect(page.getByLabel("站点名称", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "保存设置", exact: true }).click();
    await expect(
      page.getByText("系统设置已保存。", { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("站点名称", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "保存设置", exact: true }),
    ).toBeEnabled();
    const screenshots = fileURLToPath(
      new URL("../build/retired-support-browser/", import.meta.url),
    );
    await mkdir(screenshots, { recursive: true });
    await page.screenshot({
      path: join(screenshots, "admin-settings-mobile.png"),
      fullPage: true,
      animations: "disabled",
    });
    await context.addCookies([
      {
        name: "xboard_session",
        value: h.tokens[1],
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    await page.goto(server.origin + "/tickets");
    await expect(
      page.getByRole("heading", { name: "今天，也保持连接。", exact: true }),
    ).toBeVisible();
    assert.equal(
      await page
        .locator('a[href*="tickets"],a[href*="mail-templates"]')
        .count(),
      0,
    );
    await page.goto(server.origin + "/profile");
    await expect(page.getByText("邮件通知", { exact: true })).toBeVisible();
    await expect(page.getByLabel("工单回复通知", { exact: true })).toHaveCount(
      0,
    );
    await expect(
      page.getByLabel("套餐到期提醒", { exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: join(screenshots, "user-preferences-mobile.png"),
      fullPage: true,
      animations: "disabled",
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    assert.deepEqual(errors, []);
    await context.close();
    console.log(
      "✓ single Worker browser has no support/template navigation or preference; fixed email settings and 390px account remain usable under production CSP",
    );
  }
  console.log("Retired support regression passed.");
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
