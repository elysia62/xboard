import { required } from "./test-types.ts";
import type {
  AdminUserDetail,
  SiteConfig,
  AdminConfig,
} from "@xboard/api-client";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { harness, A, U, now } from "./harness.ts";
import { serveWorker, browserOptions } from "./worker-server.ts";

const h = await harness(
  3,
  { ENVIRONMENT: "production" },
  {
    assets: process.argv.includes("--browser"),
    outboundService: async () => {
      throw new Error("Unexpected outbound request");
    },
  },
);
let browser: import("@playwright/test").Browser | undefined,
  server: Awaited<ReturnType<typeof serveWorker>> | undefined;
const { api, run, one, grant } = h;
try {
  for (const table of [
    "v2_ticket",
    "v2_ticket_message",
    "ticket_attachment",
    "v2_mail_template",
    "notification_preferences",
    "notification_event",
    "notification_scan",
    "mail_campaign",
  ] as const) {
    assert.equal(
      await one("SELECT name FROM sqlite_master WHERE name=?", table),
      null,
    );
    await assert.rejects(run("SELECT * FROM " + table), /no such table/);
  }
  for (const [table, column] of [
    ["v2_user", "ticket_attachment_bytes"],
    ["v2_user", "reset_traffic_method"],
    ["v2_plan", "reset_traffic_method"],
  ] as const) {
    const columns = (
      await h.db.prepare("PRAGMA table_info(" + table + ")").all()
    ).results;
    assert.ok(!columns.some((value) => value.name === column));
  }
  const blocked: [string, number, unknown?][] = [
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
    [U + "/notification/preferences", 2],
    [U + "/notification/preferences", 2, {}],
    [A + "/mail/campaigns", 1],
    [A + "/mail/campaign", 1, {}],
    [A + "/mail/cancel", 1, {}],
  ];
  for (const [path, uid, input] of blocked) await api(path, uid, input, 404);
  const overview = await api<Record<string, unknown>>(A + "/stat/overview", 1);
  assert.ok(!Object.hasOwn(overview, "tickets"));
  const subscriptionToken = required(
    await one<{ token: string }>("SELECT token FROM v2_user WHERE id=2"),
  ).token;
  const config = await api<{ features: Record<string, unknown> }>(
    "/api/v2/client/app/getConfig?token=" + subscriptionToken,
    0,
  );
  assert.ok(!Object.hasOwn(config.features, "enable_ticket_system"));
  console.log(
    "✓ fresh baseline has no ticket/attachment/template/notification storage; retired APIs are rejected",
  );

  await grant(3, { expired_at: now() + 3600 });
  await run("UPDATE v2_user SET u=1600000 WHERE id=3");
  await api<import("@xboard/api-client").JobRunResult>(
    A + "/system/jobs/run",
    1,
    { job: "mail" },
    422,
  );
  assert.deepEqual(
    (await h.db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  const assigned = await api<AdminUserDetail>(A + "/user/detail?id=3", 1);
  await api(A + "/user/archive", 1, {
    id: 3,
    config_version: assigned.config_version,
    request_id: randomUUID(),
    note: "Archive while preserving current audit records",
  });
  assert.ok(
    required(
      await one<{ archived_at: number | null }>(
        "SELECT archived_at FROM v2_user WHERE id=3",
      ),
    ).archived_at,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM user_service_change WHERE user_id=3",
      ),
    ).n,
    1,
  );
  await assert.rejects(
    run("DELETE FROM user_service_change WHERE user_id=3"),
    /immutable_service_change/,
  );
  console.log(
    "✓ expiry/traffic notifications are absent; assignment history survives account archival and remains immutable",
  );

  if (process.argv.includes("--browser")) {
    const { chromium, expect } = await import("@playwright/test");
    const errors: string[] = [];
    server = await serveWorker({
      worker: () => h.mf,

      onError: (error) => errors.push(String(error)),
    });
    browser = await chromium.launch(browserOptions);
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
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
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(server.origin + "/admin/mail-templates");
    await expect(
      page.getByRole("heading", {
        name: "仪表盘",
        exact: true,
      }),
    ).toBeVisible();
    assert.equal(
      await page
        .locator('a[href*="tickets"],a[href*="mail-templates"]')
        .count(),
      0,
    );
    await page.goto(server.origin + "/admin/config/system");
    await expect(page.getByLabel("站点名称", { exact: true })).toBeVisible();
    const stopRegistration = page.getByRole("switch", {
      name: "停止新用户注册",
    });
    await expect(stopRegistration).toBeVisible();
    await page
      .getByLabel("站点描述", { exact: true })
      .fill("面向用户的站点说明");
    await expect(page.getByText("已自动保存", { exact: true })).toBeVisible();
    await expect(page.getByLabel("站点名称", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "保存设置", exact: true }),
    ).toHaveCount(0);
    assert.equal(
      (await h.api<SiteConfig>("/api/v1/guest/comm/config", 0))
        .site_description,
      "面向用户的站点说明",
    );
    const sections = page.getByRole("combobox", {
      name: "系统设置分类",
      exact: true,
    });
    await sections.selectOption({ label: "订阅设置" });
    await expect(page.getByLabel("月流量重置方式")).toHaveValue(
      "first_day_month",
    );
    const showProtocol = page.getByRole("switch", {
      name: "在订阅中线路名称中显示协议名称",
    });
    await showProtocol.check();
    await expect
      .poll(
        async () =>
          (await h.api<AdminConfig>(A + "/config/fetch", 1))
            .show_protocol_to_server_enable,
      )
      .toBe(true);
    await sections.selectOption({ label: "安全设置" });
    await expect(page).toHaveURL(server.origin + "/admin/config/system/safe");
    const whitelist = page.getByRole("switch", { name: "邮箱后缀白名单" });
    const suffix = page.getByRole("textbox", { name: "邮箱后缀", exact: true });
    await expect(whitelist).not.toBeChecked();
    await expect(suffix).toBeHidden();
    await whitelist.check();
    await expect(suffix).toBeVisible();
    await suffix.fill("example.test");
    await expect
      .poll(
        async () =>
          (await h.api<SiteConfig>("/api/v1/guest/comm/config", 0))
            .email_whitelist_suffix,
      )
      .toEqual(["example.test"]);
    await sections.selectOption({ label: "站点设置" });
    await stopRegistration.check();
    await expect
      .poll(
        async () =>
          (await h.api<SiteConfig>("/api/v1/guest/comm/config", 0))
            .registration_open,
      )
      .toBe(false);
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
        value: required(h.tokens[1]),
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    await page.goto(server.origin + "/tickets");
    await expect(
      page.getByRole("heading", { name: "我的订阅", exact: true }),
    ).toBeVisible();
    assert.equal(
      await page
        .locator('a[href*="tickets"],a[href*="mail-templates"]')
        .count(),
      0,
    );
    await page.goto(server.origin + "/profile");
    await expect(page.getByRole("switch")).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "修改密码", exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: join(screenshots, "user-account-mobile.png"),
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
      "✓ single Worker browser has no support/template navigation or preference; account forms remain usable at 390px under production CSP",
    );
  }
  console.log("Retired support regression passed.");
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
