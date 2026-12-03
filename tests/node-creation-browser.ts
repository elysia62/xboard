import type { Group } from "@xboard/api-client";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { A, harness } from "./harness.ts";
import { browserOptions, serveWorker } from "./worker-server.ts";

const h = await harness(1, {}, { assets: true });
await h.run("DELETE FROM v2_plan");
await h.run("DELETE FROM v2_server_group");
const errors: string[] = [];
const server = await serveWorker({
  worker: () => h.mf,
  onError: (error) => errors.push(String(error)),
});
const browser = await chromium.launch(browserOptions);
await mkdir("build/ui-alignment", { recursive: true });
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 1440 ? 1000 : 844 },
      ...(width === 390 ? { isMobile: true, hasTouch: true } : {}),
    });
    page.on("pageerror", (error) => errors.push(error.message));
    let groupSaves = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === A + "/server/group/save")
        groupSaves++;
    });
    await page.context().addCookies([
      {
        name: "xboard_session",
        value: h.tokens[0]!,
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === server.origin
        ? route.continue()
        : route.abort(),
    );
    await page.goto(server.origin + "/admin/servers");
    await page.getByRole("button", { name: "添加节点", exact: true }).click();
    const nodeDialog = page.getByRole("dialog", {
      name: "新建节点",
      exact: true,
    });
    const protocol = nodeDialog.getByLabel("协议类型", { exact: true });
    await expect(protocol).toHaveValue("");
    await expect(
      nodeDialog.getByText("请先选择协议类型", { exact: true }),
    ).toBeVisible();
    await expect(nodeDialog.getByLabel("安全性", { exact: true })).toHaveCount(
      0,
    );
    await nodeDialog
      .getByLabel("节点名称", { exact: true })
      .fill(`New node ${width}`);
    await nodeDialog
      .getByLabel("节点地址", { exact: true })
      .fill("new.example.test");
    const customId = nodeDialog.getByLabel("自定义节点ID((选填))", {
      exact: true,
    });
    const portHelp = nodeDialog.getByRole("button", {
      name: "连接端口说明",
      exact: true,
    });
    const portText = nodeDialog.getByText("用户实际连接使用的端口号。", {
      exact: false,
    });
    await expect(portText).toBeHidden();
    await portHelp.focus();
    await expect(portText).toBeVisible();
    await customId.focus();
    await expect(portText).toBeHidden();
    await expect(nodeDialog.getByText("未选择路由组")).toHaveCount(0);
    const code = `edge-${width}`;
    await expect(customId).toBeEmpty();
    await expect(customId).toHaveAttribute("placeholder", "请输入自定义节点ID");
    await customId.fill(code);
    await nodeDialog.getByRole("button", { name: "提交", exact: true }).click();
    assert.equal(
      await protocol.evaluate(
        (element) =>
          element instanceof HTMLSelectElement && element.validity.valueMissing,
      ),
      true,
    );
    await expect(nodeDialog).toBeVisible();
    await expect(protocol).toBeFocused();
    const createGroup = nodeDialog.getByRole("button", {
      name: "添加权限组",
      exact: true,
    });
    await createGroup.click();
    const groupDialog = page.getByRole("dialog", {
      name: "创建权限组",
      exact: true,
    });
    await expect(groupDialog).toBeVisible();
    await expect(
      groupDialog.getByRole("button", { name: "创建权限组", exact: true }),
    ).toBeDisabled();
    await groupDialog.getByLabel("组名称", { exact: true }).fill(" Inline ");
    await expect(groupDialog.getByRole("alert")).toHaveText(
      "组名只能包含字母、数字、中文、下划线和连字符",
    );
    await expect(
      groupDialog.getByRole("button", { name: "创建权限组", exact: true }),
    ).toBeDisabled();
    assert.equal(groupSaves, 0);
    await groupDialog.getByLabel("组名称", { exact: true }).fill("取消测试");
    await page.keyboard.press("Escape");
    await expect(groupDialog).toHaveCount(0);
    await expect(createGroup).toBeFocused();
    await expect(
      nodeDialog.getByLabel("节点名称", { exact: true }),
    ).toHaveValue(`New node ${width}`);
    await createGroup.click();
    await expect(groupDialog.getByLabel("组名称", { exact: true })).toHaveValue(
      "",
    );
    await groupDialog
      .getByLabel("组名称", { exact: true })
      .fill(`Inline-${width}`);
    await page.screenshot({
      path: `build/ui-alignment/admin-inline-group-${width}.png`,
      animations: "disabled",
    });
    const metrics = await groupDialog.boundingBox();
    assert.equal(metrics?.width, width === 1440 ? 448 : 390);
    if (width === 390) {
      assert.equal(metrics.x, 0);
      assert.equal(metrics.y + metrics.height, 844);
    }
    // A failed save preserves the parent draft and allows one successful retry.
    await page.route(
      "**/api/v2/admin/server/group/save",
      (route) =>
        route.fulfill({
          status: 503,
          contentType: "application/json",
          json: {
            error: { code: "unavailable", message: "暂时无法创建权限组" },
          },
        }),
      { times: 1 },
    );
    await groupDialog
      .getByRole("button", { name: "创建权限组", exact: true })
      .click();
    await expect(groupDialog.getByRole("alert")).toContainText(
      "暂时无法创建权限组",
    );
    await expect(groupDialog.getByLabel("组名称", { exact: true })).toHaveValue(
      `Inline-${width}`,
    );
    await page.route(
      "**/api/v2/admin/server/group/fetch?all=1",
      (route) =>
        route.fulfill({
          status: 503,
          json: {
            error: { code: "unavailable", message: "暂时无法加载权限组" },
          },
        }),
      { times: 1 },
    );
    await groupDialog
      .getByRole("button", { name: "创建权限组", exact: true })
      .click();
    await expect(groupDialog).toHaveCount(0);
    await expect(createGroup).toBeFocused();
    await expect(nodeDialog.getByRole("alert")).toContainText(
      "暂时无法加载权限组",
    );
    await nodeDialog.getByRole("button", { name: "重新加载权限组" }).click();
    const groups = await h.api<Group[]>(A + "/server/group/fetch?all=1", 1);
    const matches = groups.filter((group) => group.name === `Inline-${width}`);
    assert.equal(matches.length, 1);
    assert.equal(
      groups.some((group) => group.name === "取消测试"),
      false,
    );
    await expect(
      nodeDialog.getByLabel("节点名称", { exact: true }),
    ).toHaveValue(`New node ${width}`);
    await expect(
      nodeDialog.getByLabel("自定义节点ID((选填))", { exact: true }),
    ).toHaveValue(code);
    const picker = nodeDialog.getByRole("combobox", {
      name: "权限组",
      exact: true,
    });
    await picker.fill(`Inline-${width}`);
    const newOption = nodeDialog
      .getByRole("listbox", { name: "权限组", exact: true })
      .getByRole("option", { name: `Inline-${width}`, exact: true });
    await expect(newOption).toHaveAttribute("aria-selected", "false");
    await newOption.click();
    await picker.press("Escape");
    assert.equal(groupSaves, 2);
    // A second administrator created this group after the editor loaded.
    const concurrentName = `Concurrent_${width}`;
    await h.api(A + "/server/group/save", 1, { name: concurrentName });
    await createGroup.click();
    await groupDialog
      .getByLabel("组名称", { exact: true })
      .fill(concurrentName);
    await groupDialog
      .getByRole("button", { name: "创建权限组", exact: true })
      .click();
    await expect(groupDialog.getByRole("alert")).toContainText(
      "同名权限组已存在",
    );
    await groupDialog
      .getByRole("button", { name: "取消", exact: true })
      .click();
    await expect(createGroup).toBeFocused();
    await picker.fill(concurrentName);
    await expect(
      nodeDialog.getByRole("option", { name: concurrentName, exact: true }),
    ).toBeVisible();
    await picker.press("Escape");
    await expect(
      nodeDialog.getByRole("button", {
        name: `移除权限组 Inline-${width}`,
        exact: true,
      }),
    ).toBeVisible();
    await protocol.selectOption("vless");
    await expect(nodeDialog.getByLabel("安全性", { exact: true })).toHaveValue(
      "none",
    );
    await nodeDialog.getByRole("button", { name: "提交", exact: true }).click();
    await expect(nodeDialog).toHaveCount(0);
    const node = await h.one<{
      id: number;
      code: string | null;
      type: string;
      group_ids: string;
    }>(
      "SELECT id,code,type,group_ids FROM v2_server WHERE name=?",
      `New node ${width}`,
    );
    assert.ok(node);
    assert.ok(Number.isInteger(node.id) && node.id > 0);
    assert.equal(node.code, code);
    assert.equal(node.type, "vless");
    assert.ok(JSON.parse(node.group_ids).includes(matches[0]!.id));
    const row = page.getByRole("row").filter({ hasText: `New node ${width}` });
    const openEdit = async () => {
      await row
        .getByRole("button", { name: `操作 New node ${width}`, exact: true })
        .click();
      await row.getByRole("button", { name: "编辑", exact: true }).click();
    };
    await openEdit();
    const editor = page.getByRole("dialog", { name: "编辑节点", exact: true });
    await expect(editor.getByLabel("协议类型", { exact: true })).toHaveValue(
      "vless",
    );
    const editCode = editor.getByLabel("自定义节点ID((选填))", { exact: true });
    await expect(editCode).toHaveValue(code);
    for (const next of [`modified-${width}`, ""]) {
      await editCode.fill(next);
      await editor.getByRole("button", { name: "提交", exact: true }).click();
      await expect(editor).toHaveCount(0);
      const saved: { code: string | null } | null = await h.one<{
        code: string | null;
      }>("SELECT code FROM v2_server WHERE id=?", node.id);
      assert.ok(saved);
      assert.equal(saved.code, next || null);
      await openEdit();
      await expect(editCode).toHaveValue(next);
    }
    await editor.getByRole("button", { name: "取消", exact: true }).click();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log(
    "✓ Desktop/mobile node drafts preserve the selected groups, require a protocol and can create, edit and clear a text code while retaining the database ID",
  );
} finally {
  await browser.close();
  await server.close();
  await h.dispose();
}
