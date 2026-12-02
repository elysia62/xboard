import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import {
  hash_password,
  initSync,
} from "../packages/wasm/generated/xboard_wasm.js";
import { harness } from "./harness.mjs";
import { browserOptions, serveWorker } from "./worker-server.mjs";

const artifacts = join(import.meta.dirname, "../build/ui-alignment");
await mkdir(artifacts, { recursive: true });
initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const h = await harness(2, {}, { assets: true });
const password = randomBytes(20).toString("base64url");
await h.run(
  "UPDATE v2_user SET password=?",
  hash_password(password, randomBytes(16)),
);
await h.grant(2);
const description = "使用文档与订阅服务";
await h.run(
  "INSERT OR REPLACE INTO v2_settings(key,value) VALUES('site_description',?)",
  JSON.stringify(description),
);
const errors: string[] = [];
const server = await serveWorker({
  worker: () => h.mf,
  onError: (error: unknown) => errors.push(String(error)),
});
const browser = await chromium.launch(browserOptions);
const measurements: Record<string, unknown> = {};
try {
  for (const width of [1440, 390]) {
    for (const admin of [false, true]) {
      const context = await browser.newContext({
        viewport: { width, height: width === 390 ? 844 : 1100 },
        isMobile: width === 390,
        hasTouch: width === 390,
      });
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/*", (route) =>
        new URL(route.request().url()).origin === server.origin
          ? route.continue()
          : route.abort(),
      );
      const key = `${admin ? "admin" : "user"}-login-${width}`;
      await page.goto(server.origin + (admin ? "/admin/" : "/"));
      const email = page.getByLabel("邮箱地址", { exact: true });
      const secret = page.getByLabel("密码", { exact: true });
      await expect(email).toBeVisible();
      await expect(email).toHaveAttribute(
        "placeholder",
        admin ? "name@example.com" : "邮箱",
      );
      await expect(secret).toHaveAttribute(
        "placeholder",
        admin ? "请输入密码" : "密码",
      );
      await expect(
        page.getByRole("button", {
          name: admin ? "登录" : "登入",
          exact: true,
        }),
      ).toBeVisible();
      await expect(page.getByText("注册", { exact: true })).toHaveCount(0);
      await expect(page.getByText(/忘记密码/)).toHaveCount(0);
      if (admin) {
        await expect(
          page.getByRole("heading", { name: "登录", exact: true }),
        ).toBeVisible();
        await expect(
          page.getByText("请输入您的邮箱和密码登录系统", { exact: true }),
        ).toBeVisible();
        assert.equal(
          await email.evaluate((el) => el.getBoundingClientRect().height),
          36,
        );
      } else {
        await expect(page).toHaveTitle("登录页 | Xboard Edge");
        await expect(
          page.getByText(description, { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "登录", exact: true }),
        ).toHaveCount(0);
        assert.equal(
          await page
            .locator(".auth-panel")
            .evaluate((el) => el.getBoundingClientRect().width),
          Math.min(width, 448),
        );
        assert.equal(
          await email.evaluate((el) => el.getBoundingClientRect().height),
          34,
        );
      }
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        )
        .toBe(true);
      measurements[key] = await page.evaluate(() =>
        Object.fromEntries(
          [
            ".auth-container",
            ".auth-panel",
            ".auth-site-name",
            ".auth-heading",
            ".auth-form .input",
            ".auth-form .full-width",
          ].map((selector) => {
            const element = document.querySelector(selector)!;
            const box = element.getBoundingClientRect(),
              style = getComputedStyle(element);
            return [
              selector,
              {
                x: box.x,
                y: box.y,
                width: box.width,
                height: box.height,
                fontSize: style.fontSize,
                lineHeight: style.lineHeight,
                padding: style.padding,
                margin: style.margin,
              },
            ];
          }),
        ),
      );
      await page.screenshot({
        path: join(artifacts, key + ".png"),
        fullPage: true,
      });
      if (!admin) {
        await page.getByRole("button", { name: "登入", exact: true }).click();
        await expect(page.getByRole("alert")).toHaveText("请输入用户名和密码");
      }
      await email.fill(admin ? "user1@example.test" : "user2@example.test");
      await secret.fill(password);
      await page.getByRole("button", { name: "显示密码", exact: true }).click();
      await expect(secret).toHaveAttribute("type", "text");
      await page.getByRole("button", { name: "隐藏密码", exact: true }).click();
      let siteConfigRequests = 0;
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/v1/guest/comm/config")
          siteConfigRequests++;
      });
      await page
        .getByRole("button", { name: admin ? "登录" : "登入", exact: true })
        .click();
      const trigger = page.getByRole("button", {
        name: "账户菜单",
        exact: true,
      });
      await expect(trigger).toBeVisible();
      await expect(page.getByRole("button", { name: /全屏/ })).toHaveCount(0);
      if (!admin) {
        await expect(page).toHaveTitle("仪表盘 | Xboard Edge");
        await expect(
          page.getByText("学习如何使用 Xboard Edge", { exact: true }),
        ).toBeVisible();
        expect(siteConfigRequests).toBe(1);
        await page
          .getByRole("button", {
            name: "一键订阅 快速将节点导入对应客户端进行使用",
            exact: true,
          })
          .click();
        const subscription = page.getByRole("dialog", { name: "一键订阅" });
        await expect(
          subscription.getByRole("button", {
            name: "复制订阅地址",
            exact: true,
          }),
        ).toBeVisible();
        expect(siteConfigRequests).toBe(1);
        await page.keyboard.press("Escape");
        await expect(subscription).toBeHidden();
      }
      const menu = page.getByRole("group", { name: "账户操作" });
      if (width === 390) {
        await trigger.tap();
        await expect(menu).toBeVisible();
        await expect(trigger).toHaveAttribute("aria-expanded", "true");
        await trigger.tap();
        await expect(menu).not.toBeVisible();
        await expect(trigger).toHaveAttribute("aria-expanded", "false");
      }
      await trigger.focus();
      await page.keyboard.press("ArrowDown");
      await expect(menu).toBeVisible();
      const link = menu.getByRole("link", {
        name: admin ? "系统设置" : "个人中心",
        exact: true,
      });
      await expect(link).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(
        menu.getByRole("button", {
          name: admin ? "退出登录" : "登出",
          exact: true,
        }),
      ).toBeFocused();
      await page.keyboard.press("Home");
      await expect(link).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(menu).not.toBeVisible();
      await expect(trigger).toBeFocused();
      if (!admin && width === 1440) {
        await trigger.hover();
        await expect(menu).toBeVisible();
        await page.mouse.move(500, 300);
        await expect(menu).not.toBeVisible();
        await trigger.hover();
        await expect(menu).toBeVisible();
        await link.click();
        await expect(page).toHaveURL(/\/profile$/);
      }
      if (width === 390) {
        const toggle = page.getByRole("button", {
          name: "打开菜单",
          exact: true,
        });
        await toggle.click();
        const navigation = page.getByRole("dialog", {
          name: admin ? "管理导航" : "用户导航",
        });
        await expect(navigation).toBeVisible();
        const navLinks = navigation.locator(
          "a[href]:visible, button:not(:disabled):visible",
        );
        await navLinks.last().focus();
        await page.keyboard.press("Tab");
        await expect(navLinks.first()).toBeFocused();
        await page.keyboard.press("Shift+Tab");
        await expect(navLinks.last()).toBeFocused();
        assert.equal(
          await page
            .locator(".workspace")
            .evaluate((el) => (el as HTMLElement).inert),
          true,
        );
        await page.keyboard.press("Escape");
        await expect(toggle).toBeFocused();
        assert.equal(
          await page
            .locator(".workspace")
            .evaluate((el) => (el as HTMLElement).inert),
          false,
        );
      }
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        )
        .toBe(true);
      await page.screenshot({
        path: join(artifacts, `${admin ? "admin" : "user"}-shell-${width}.png`),
        fullPage: true,
      });
      await trigger.click();
      await menu
        .getByRole("button", {
          name: admin ? "退出登录" : "登出",
          exact: true,
        })
        .click();
      if (!admin) {
        const confirmation = page.getByRole("dialog", { name: "提示" });
        await expect(
          confirmation.getByText("确认退出?", { exact: true }),
        ).toBeVisible();
        await confirmation
          .getByRole("button", { name: "取消", exact: true })
          .click();
        await expect(confirmation).not.toBeVisible();
        await trigger.click();
        await menu.getByRole("button", { name: "登出", exact: true }).click();
        await confirmation
          .getByRole("button", { name: "确认", exact: true })
          .click();
      }
      await expect(email).toBeVisible();
      await expect(trigger).not.toBeVisible();
      await context.close();
    }
  }
  assert.deepEqual(errors, []);
  await writeFile(
    join(artifacts, "auth-shell-measurements.json"),
    JSON.stringify(measurements, null, 2),
  );
  console.log(
    "✓ Four real desktop/mobile user/admin login/logout journeys, password visibility, account keyboard/hover/touch, mobile focus trap/inert and eight screenshots passed",
  );
} finally {
  await browser.close();
  await server.close();
  await h.dispose();
}
