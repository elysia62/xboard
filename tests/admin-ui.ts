import type { AdminNode } from "@xboard/api-client";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { harness, A } from "./harness.ts";
import { serveWorker, browserOptions } from "./worker-server.ts";
const h = await harness(4, {}, { assets: true });
let browser, server;
const directory = "build/ui-alignment";
await mkdir(directory, { recursive: true });
try {
  await h.grant(2);
  await h.api(A + "/server/manage/save", 1, {
    name: "香港 · 专线 01",
    type: "vmess",
    host: "hk.example.test",
    port: 443,
    server_port: 443,
    group_ids: [1],
    protocol_settings: { tls: { enabled: false } },
  });
  await h.api(A + "/server/manage/save", 1, {
    name: "日本 · 高速 02",
    type: "trojan",
    host: "jp.example.test",
    port: 443,
    server_port: 443,
    group_ids: [1],
    protocol_settings: { tls: { enabled: true } },
  });
  await h.run(
    "INSERT INTO online_device(node_id,user_id,ip,seen_at) SELECT id,2,'192.0.2.1',unixepoch() FROM v2_server WHERE name='香港 · 专线 01'",
  );
  server = await serveWorker({
    worker: () => h.mf,
  });
  browser = await chromium.launch(browserOptions);
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    timezoneId: "Asia/Shanghai",
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.context().addCookies([
    {
      name: "xboard_session",
      value: h.tokens[0]!,
      url: server.origin,
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
  for (const width of [1440, 390]) {
    const height = width === 1440 ? 1000 : 844;
    await page.setViewportSize({ width, height });
    for (const screen of ["users", "servers"]) {
      await page.goto(server.origin + "/admin/" + screen);
      await expect(
        page.getByRole("heading", {
          name: screen === "users" ? "用户管理" : "节点管理",
          exact: true,
        }),
      ).toBeVisible();
      const row = page.getByRole("row").filter({
        hasText: screen === "users" ? "user2@example.test" : "香港 · 专线 01",
      });
      await expect(row).toBeVisible();
      if (width === 390) {
        const brandbar = await page
          .locator(".admin-mobile-brandbar")
          .boundingBox();
        assert.ok(brandbar && brandbar.y === 0 && brandbar.height === 64);
        const searchButton = await page
          .getByRole("button", { name: "搜索菜单和功能", exact: true })
          .boundingBox();
        assert.ok(searchButton && searchButton.y >= 64);
      }
      await page.screenshot({
        path: `${directory}/${screen}-${width}.png`,
        fullPage: true,
      });
      const metrics = await page.evaluate(() => ({
        width: innerWidth,
        scroll: document.documentElement.scrollWidth,
        header: Array.from(
          document.querySelectorAll<HTMLElement>("thead th"),
        ).map((e) => ({
          text: e.innerText.trim(),
          size: getComputedStyle(e).fontSize,
          height: e.getBoundingClientRect().height,
        })),
      }));
      assert.ok(metrics.scroll <= width + 1, JSON.stringify(metrics));
      if (screen === "users") {
        const operations = page.getByRole("button", {
          name: "操作",
          exact: true,
        });
        await operations.click();
        const popup = page.locator(".admin-user-operations-menu:popover-open");
        await expect(popup).toBeVisible();
        const trigger = await operations.boundingBox(),
          menu = await popup.boundingBox();
        assert.ok(
          trigger &&
            menu &&
            Math.abs(menu.width - 128) < 1 &&
            menu.height < 400,
        );
        const left = Math.max(
          0,
          Math.min(
            width - menu.width,
            trigger.x + (trigger.width - menu.width) / 2,
          ),
        );
        assert.ok(
          Math.abs(menu.x - left) < 2 &&
            Math.abs(menu.y - trigger.y - trigger.height - 4) < 2,
          JSON.stringify([trigger, menu]),
        );
        await page.keyboard.press("Escape");
        await page
          .getByRole("button", { name: "创建用户", exact: true })
          .click();
        const createDialog = page.getByRole("dialog", { name: "创建用户" });
        const createRect = await createDialog.boundingBox();
        assert.ok(
          createRect && createRect.width === Math.min(width, 576),
          JSON.stringify(createRect),
        );
        console.log("创建用户", width, JSON.stringify(createRect));
        await page.screenshot({
          path: directory + "/admin-user-create-" + width + ".png",
        });
        await createDialog
          .getByRole("button", { name: "取消", exact: true })
          .click();
        await expect(row.locator('[data-label="注册时间"]')).toHaveText(
          /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
        );
        await expect(row.locator('[data-label="到期时间"]')).toHaveText(
          /^\d{4}-\d{2}-\d{2}$/,
        );
        await expect(row.locator('[data-label="总流量"]')).toHaveText(
          "1.91 MB",
        );
        await expect(row.locator('[data-label="订阅"]')).toContainText(
          "Assigned",
        );
        await expect(row.locator('[data-label="在线设备"]')).toContainText("1");
        await row
          .getByRole("button", { name: "操作 user2@example.test", exact: true })
          .click();
        await expect(
          row.getByRole("button", { name: "重置密码", exact: true }),
        ).toBeVisible();
        await page.screenshot({
          path: `${directory}/user-actions-${width}.png`,
          fullPage: false,
        });
        await expect(
          row.getByRole("button", { name: "重置密码", exact: true }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        const actionTrigger = row.getByRole("button", {
          name: "操作 user2@example.test",
          exact: true,
        });
        await actionTrigger.focus();
        await page.keyboard.press("Enter");
        await expect(
          row.getByRole("button", { name: "重置密码", exact: true }),
        ).toBeVisible();
        if (width === 390) {
          await page.evaluate(() => window.scrollBy(0, 120));
          await expect(
            row.getByRole("button", { name: "重置密码", exact: true }),
          ).toBeHidden();
          await actionTrigger.click();
        }
        await row
          .getByRole("button", { name: "重置密码", exact: true })
          .click();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        await page.screenshot({
          path: `${directory}/reset-password-${width}.png`,
          fullPage: false,
        });
        await dialog
          .getByLabel("新密码", { exact: true })
          .fill(`BrowserResetPassword${width}!`);
        await dialog
          .getByLabel("确认新密码", { exact: true })
          .fill(`BrowserResetPassword${width}!`);
        await dialog
          .getByRole("button", { name: "重置密码", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        await page
          .getByRole("button", { name: "高级筛选", exact: true })
          .click();
        const filterSheet = page.getByRole("dialog", {
          name: "高级筛选",
          exact: true,
        });
        const sheetRect = await filterSheet.boundingBox();
        assert.ok(
          sheetRect &&
            sheetRect.width === Math.min(width, 448) &&
            sheetRect.height === height,
        );
        await filterSheet
          .getByRole("button", { name: "添加条件", exact: true })
          .click();
        await filterSheet
          .getByLabel("条件 1的字段", { exact: true })
          .selectOption("email");
        await filterSheet
          .getByLabel("条件 1的值", { exact: true })
          .fill("user2");
        await page.screenshot({
          path: `${directory}/user-filters-${width}.png`,
          fullPage: false,
        });
        await page.keyboard.press("Escape");
        await expect(filterSheet).toHaveCount(0);
      } else {
        const toggle = row.getByRole("switch", {
          name: "显示节点 香港 · 专线 01",
        });
        const original = await toggle.isChecked();
        await toggle.click();
        await expect(toggle).toBeChecked({ checked: !original });
        const nodes = await h.api<AdminNode[]>(
          A + "/server/manage/getNodes",
          1,
        );
        assert.equal(
          !!nodes.find((n) => n.name === "香港 · 专线 01")!.show,
          !original,
        );
      }
      await page
        .getByRole("button", {
          name: screen === "users" ? "操作" : "显示列",
          exact: true,
        })
        .click();
      await expect(page.getByText("切换显示列", { exact: true })).toBeVisible();
      const label = screen === "users" ? "注册时间" : "部署方式";
      await page.getByRole("checkbox", { name: label, exact: true }).uncheck();
      await expect(row.locator(`[data-label="${label}"]`)).toBeHidden();
      await page.getByRole("checkbox", { name: label, exact: true }).check();
      await page.keyboard.press("Escape");
    }
  }
  // Exercise the real API-backed pagination and filters after the compact fixtures
  // have been captured, so screenshots remain readable.
  await h.run(
    "WITH RECURSIVE ids(id) AS (SELECT 100 UNION ALL SELECT id+1 FROM ids WHERE id<124) INSERT INTO v2_user(id,email,password,uuid,token,banned) SELECT id,'paging-'||id||'@example.test','unused',lower(hex(randomblob(16))),lower(hex(randomblob(32))),id%2 FROM ids",
  );
  await h.run(
    "UPDATE v2_user SET transfer_enable=2147483648,expired_at=? WHERE id=123",
    Date.parse("2030-01-02T00:00:00+08:00") / 1000,
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(server.origin + "/admin/users");
  await expect(page.locator("tbody tr")).toHaveCount(20);
  await page.getByLabel("每页显示", { exact: true }).selectOption("50");
  await expect(page.locator("tbody tr")).toHaveCount(29);
  await page.getByLabel("用户邮箱", { exact: true }).fill("paging-");
  await expect(page.locator("tbody tr")).toHaveCount(25);
  await page.getByLabel("每页显示", { exact: true }).selectOption("20");
  await expect(page.locator("tbody tr")).toHaveCount(20);
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(page.locator("tbody tr")).toHaveCount(5);
  await page.getByRole("button", { name: "高级筛选", exact: true }).click();
  const filters = page.getByRole("dialog", { name: "高级筛选", exact: true });
  await expect(filters).toBeVisible();
  const filterBox = await filters.boundingBox();
  assert.ok(filterBox && filterBox.width === 448 && filterBox.height === 1000);
  await filters.getByRole("button", { name: "添加条件", exact: true }).click();
  await filters
    .getByLabel("条件 1的字段", { exact: true })
    .selectOption("banned");
  await filters.getByLabel("条件 1的值", { exact: true }).selectOption("1");
  await filters.getByRole("button", { name: "应用筛选", exact: true }).click();
  await expect(page.locator("tbody tr")).toHaveCount(12);
  await expect(page.getByLabel("跳转页码")).toHaveValue("1");
  await expect(page.locator("tbody tr").first()).toContainText("封禁");
  const openFilters = () =>
    page.getByRole("button", { name: /^高级筛选/ }).click();
  const addCondition = async (index: number, field: string) => {
    await filters
      .getByRole("button", { name: "添加条件", exact: true })
      .click();
    await filters
      .getByLabel(`条件 ${index}的字段`, { exact: true })
      .selectOption(field);
  };
  await openFilters();
  await addCondition(2, "id");
  await filters
    .getByLabel("条件 2的运算符", { exact: true })
    .selectOption("gt");
  await filters.getByLabel("条件 2的值", { exact: true }).fill("110");
  await filters.getByRole("button", { name: "应用筛选", exact: true }).click();
  await expect(page.locator("tbody tr")).toHaveCount(7);
  await openFilters();
  await addCondition(3, "transfer_enable");
  await filters.getByLabel("条件 3的值", { exact: true }).fill("1");
  await page.keyboard.press("Escape");
  await expect(page.locator("tbody tr")).toHaveCount(7);
  await openFilters();
  await expect(filters.getByLabel("条件 3的字段", { exact: true })).toHaveCount(
    0,
  );
  await addCondition(3, "transfer_enable");
  await filters.getByLabel("条件 3的值", { exact: true }).fill("1");
  await addCondition(4, "expired_at");
  await filters
    .getByLabel("条件 4的运算符", { exact: true })
    .selectOption("eq");
  await filters.getByLabel("条件 4的值", { exact: true }).fill("2030-01-02");
  await filters.getByRole("button", { name: "应用筛选", exact: true }).click();
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody tr")).toContainText(
    "paging-123@example.test",
  );
  await page.getByRole("button", { name: "操作", exact: true }).click();
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: /^导出 CSV/ }).click();
  const exportFile = await downloaded;
  const exportPath = await exportFile.path();
  assert.ok(exportPath);
  const exportText = await readFile(exportPath, "utf8");
  assert.ok(exportText.includes("paging-123@example.test"));
  assert.ok(!exportText.includes("paging-121@example.test"));
  assert.equal(exportText.trim().split(/\r?\n/).length, 2);
  await openFilters();
  await expect(filters.getByLabel("条件 3的值", { exact: true })).toHaveValue(
    "1",
  );
  await expect(filters.getByLabel("条件 4的值", { exact: true })).toHaveValue(
    "2030-01-02",
  );
  await filters
    .getByRole("button", { name: "删除条件 4", exact: true })
    .click();
  await filters
    .getByRole("button", { name: "删除条件 3", exact: true })
    .click();
  await filters.getByRole("button", { name: "应用筛选", exact: true }).click();
  await expect(page.locator("tbody tr")).toHaveCount(7);
  await page
    .getByRole("button", { name: "搜索菜单和功能", exact: true })
    .click();
  const navigation = page.getByRole("dialog", {
    name: "菜单导航",
    exact: true,
  });
  await expect(navigation).toBeVisible();
  await navigation.getByLabel("搜索菜单", { exact: true }).fill("不存在的页面");
  await expect(navigation).toContainText("未找到结果");
  await page.keyboard.press("Escape");
  await expect(navigation).toBeHidden();
  await page.keyboard.press("Control+k");
  await expect(navigation).toBeVisible();
  await navigation.getByLabel("搜索菜单", { exact: true }).fill("节点管理");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(navigation).toBeHidden();
  await expect(
    page.getByRole("heading", { name: "节点管理", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "切换深色模式", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.screenshot({
    path: `${directory}/servers-dark-1440.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "切换浅色模式", exact: true }).click();
  assert.deepEqual(errors, []);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
    await page.goto(server.origin + "/admin/");
    const panel = page.locator(".dashboard-ranking-panel").first();
    const range = panel.getByRole("combobox");
    await range.scrollIntoViewIfNeeded();
    const rangeBox = await range.boundingBox(),
      heading = await panel.getByRole("heading", { level: 2 }).boundingBox();
    assert.ok(
      rangeBox &&
        heading &&
        rangeBox.width === 120 &&
        rangeBox.height === 36 &&
        rangeBox.x > heading.x,
    );
    await range.selectOption("custom");
    await panel.getByText(/\d{4}-\d{2}-\d{2} – /).click();
    const start = panel.getByLabel("开始日期（UTC）"),
      end = panel.getByLabel("结束日期（UTC）");
    await start.fill("2026-10-01");
    await end.fill("2026-10-07");
    const result = page.waitForRequest(
      (request) =>
        request.url().includes("/stat/ranking?") &&
        request.url().includes("start=2026-10-01") &&
        request.url().includes("end=2026-10-07"),
    );
    await panel.getByRole("button", { name: "查询排名" }).click();
    await result;
    await page.goto(server.origin + "/admin/traffic");
    const form = page.locator(".traffic-ranking-filters");
    const selectBox = await form.getByLabel("排名对象").boundingBox(),
      button = await form
        .getByRole("button", { name: "查询排名" })
        .boundingBox();
    assert.ok(
      selectBox &&
        button &&
        Math.abs(selectBox.y - button.y) <= 1 &&
        selectBox.x < button.x,
    );
    assert.ok(button.x + button.width <= width);
    await page.screenshot({
      path: directory + "/admin-traffic-" + width + ".png",
    });
  }
  console.log(
    "PASS: desktop/mobile screenshots, no overflow, user data, row menus, password reset, node visibility, column hiding, API pagination, live search/filter and keyboard menu search",
  );
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
