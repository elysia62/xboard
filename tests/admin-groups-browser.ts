import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, expect, type Locator } from "@playwright/test";
import { A, harness } from "./harness.ts";
import { browserOptions, serveWorker } from "./worker-server.ts";

const h = await harness(3, {}, { assets: true });
const errors: string[] = [];
let server: Awaited<ReturnType<typeof serveWorker>> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  await h.grant(2);
  await h.api(A + "/server/manage/save", 1, {
    name: "Group test node",
    type: "vmess",
    host: "group.example.test",
    port: 443,
    server_port: 443,
    group_ids: [1],
    protocol_settings: { tls: { enabled: false } },
  });
  await h.run(
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10) INSERT INTO v2_server_group(name) SELECT '目录-' || i FROM n",
  );
  server = await serveWorker({
    worker: () => h.mf,
    onError: (error) => errors.push(String(error)),
  });
  browser = await chromium.launch(browserOptions);
  const directory = "build/ui-alignment";
  await mkdir(directory, { recursive: true });
  for (const width of [1440, 390]) {
    const height = width === 1440 ? 1000 : 844;
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: width === 390,
      hasTouch: width === 390,
    });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === server!.origin
        ? route.continue()
        : route.abort(),
    );
    await page.context().addCookies([
      {
        name: "xboard_session",
        value: h.tokens[0]!,
        url: server!.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    await page.goto(server!.origin + "/admin/groups");

    const row = (name: string): Locator =>
      page
        .getByRole("row")
        .filter({ has: page.getByRole("cell", { name, exact: true }) });
    const search = page.getByLabel("搜索权限组", { exact: true });
    await expect(search).toHaveAttribute("placeholder", "搜索权限组...");
    const pager = page.getByLabel("跳转页码", { exact: true });
    const size = page.getByLabel("每页显示", { exact: true });
    const checkDialog = async (dialog: Locator, desktopWidth: number) => {
      const box = await dialog.boundingBox();
      assert.ok(box);
      assert.equal(box.width, width === 390 ? width : desktopWidth);
      if (width === 390) assert.equal(box.y + box.height, height);
    };

    await expect(size).toHaveValue("10");
    await expect(page.locator("tbody tr")).toHaveCount(10);
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    await expect(row("Assigned")).toBeVisible();
    await search.fill("aSsIgN");
    await expect(pager).toHaveValue("1");
    await expect(page.locator("tbody tr")).toHaveCount(1);
    const assigned = row("Assigned");
    const users = assigned.locator('[data-label="用户数量"]'),
      nodes = assigned.locator('[data-label="节点数量"]');
    await expect(users).toHaveText("1");
    await expect(nodes).toHaveText("1");
    if (width === 390) {
      const userBox = await users.boundingBox(),
        nodeBox = await nodes.boundingBox();
      assert.ok(userBox && nodeBox);
      assert.equal(userBox.y, nodeBox.y);
      assert.ok(userBox.x + userBox.width <= nodeBox.x + 1);
    }
    await page.screenshot({
      path: directory + "/admin-groups-" + width + ".png",
      animations: "disabled",
    });
    await assigned.getByRole("button", { name: "删除", exact: true }).click();
    const deletion = page.getByRole("dialog", {
      name: "确认删除",
      exact: true,
    });
    await checkDialog(deletion, 425);
    await expect(
      deletion.getByText(
        "此操作将永久删除该权限组，删除后无法恢复。确定要继续吗？",
        { exact: true },
      ),
    ).toBeVisible();
    if (width === 390) {
      const cancelBox = await deletion
        .getByRole("button", { name: "取消", exact: true })
        .boundingBox();
      const deleteBox = await deletion
        .getByRole("button", { name: "删除", exact: true })
        .boundingBox();
      assert.ok(
        cancelBox && deleteBox && cancelBox.y + cancelBox.height <= deleteBox.y,
      );
      assert.equal(cancelBox.width, deleteBox.width);
    }
    await deletion.getByRole("button", { name: "删除", exact: true }).click();
    await expect(deletion.getByRole("alert")).toContainText("引用");
    await deletion.getByRole("button", { name: "取消", exact: true }).click();
    await expect(assigned).toBeVisible();

    await search.fill("没有此权限组");
    await expect(page.getByText("暂无数据", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "重置", exact: true }).click();
    await size.selectOption("500");
    await expect(page.locator("tbody tr")).toHaveCount(12);
    if (width === 1440) {
      for (const label of ["组ID", "组名称", "用户数量", "节点数量"]) {
        const heading = page.getByRole("columnheader", {
          name: label,
          exact: true,
        });
        await heading.getByRole("button").click();
        await expect(heading).toHaveAttribute("aria-sort", "ascending");
        if (label === "组ID")
          await expect(page.locator("tbody tr").first()).toContainText(
            "Assigned",
          );
        await heading.getByRole("button").click();
        await expect(heading).toHaveAttribute("aria-sort", "descending");
        if (label === "用户数量" || label === "节点数量")
          await expect(page.locator("tbody tr").first()).toContainText(
            "Assigned",
          );
      }
    }

    await page.getByRole("button", { name: "添加权限组", exact: true }).click();
    const creation = page.getByRole("dialog", {
      name: "创建权限组",
      exact: true,
    });
    const nameInput = (dialog: Locator) =>
      dialog.getByLabel("组名称", { exact: true });
    const groupName = "管理测试-" + width;
    await checkDialog(creation, 448);
    await expect(
      creation.getByRole("button", { name: "创建权限组", exact: true }),
    ).toBeDisabled();
    for (const [value, message] of [
      ["甲", "组名至少需要2个字符"],
      ["组".repeat(51), "组名不能超过50个字符"],
      ["AB ", "组名只能包含字母、数字、中文、下划线和连字符"],
      ["AB龦", "组名只能包含字母、数字、中文、下划线和连字符"],
    ] as const) {
      await nameInput(creation).fill(value);
      await expect(creation.getByRole("alert")).toHaveText(message);
      await expect(
        creation.getByRole("button", { name: "创建权限组", exact: true }),
      ).toBeDisabled();
    }
    await nameInput(creation).fill("组".repeat(49) + "龥");
    await expect(
      creation.getByRole("button", { name: "创建权限组", exact: true }),
    ).toBeEnabled();
    await nameInput(creation).fill("Assigned");
    await creation
      .getByRole("button", { name: "创建权限组", exact: true })
      .click();
    await expect(creation.getByRole("alert")).toContainText("同名权限组");
    await nameInput(creation).fill(groupName);
    await creation
      .getByRole("button", { name: "创建权限组", exact: true })
      .click();
    await expect(creation).toHaveCount(0);
    await expect(page.getByText("创建成功", { exact: true })).toBeVisible();
    await search.fill(groupName);
    await expect(row(groupName)).toBeVisible();

    await row(groupName)
      .getByRole("button", { name: "编辑", exact: true })
      .click();
    const editing = page.getByRole("dialog", {
      name: "编辑权限组",
      exact: true,
    });
    await checkDialog(editing, 448);
    await expect(nameInput(editing)).toHaveValue(groupName);
    await nameInput(editing).fill(groupName + "-草稿");
    const record = await h.one<{ id: number }>(
      "SELECT id FROM v2_server_group WHERE name=?",
      groupName,
    );
    assert.ok(record);
    const changed = groupName + "-另一管理员";
    await h.api(A + "/server/group/save", 1, {
      id: record.id,
      name: changed,
      previous_name: groupName,
    });
    await editing.getByRole("button", { name: "更新", exact: true }).click();
    await expect(editing.getByRole("alert")).toContainText("已被修改");
    await expect(nameInput(editing)).toHaveValue(groupName + "-草稿");
    await editing.getByRole("button", { name: "取消", exact: true }).click();
    await row(changed)
      .getByRole("button", { name: "编辑", exact: true })
      .click();
    await expect(nameInput(editing)).toHaveValue(changed);
    const renamed = groupName + "-已更新";
    await nameInput(editing).fill(renamed);
    await page.screenshot({
      path: directory + "/admin-group-edit-" + width + ".png",
      animations: "disabled",
    });
    await editing.getByRole("button", { name: "更新", exact: true }).click();
    await expect(editing).toHaveCount(0);
    await expect(page.getByText("更新成功", { exact: true })).toBeVisible();
    await row(renamed)
      .getByRole("button", { name: "删除", exact: true })
      .click();
    await expect(deletion).toContainText(renamed);
    await deletion.getByRole("button", { name: "删除", exact: true }).click();
    await expect(deletion).toHaveCount(0);
    await expect(page.getByText("暂无数据", { exact: true })).toBeVisible();
    assert.equal(
      await h.one("SELECT id FROM v2_server_group WHERE id=?", record.id),
      null,
    );
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log(
    "✓ Group lists search across pages, sort counts, render mobile cards, protect referenced groups, and retain drafts on concurrent renames at 1440px and 390px.",
  );
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
