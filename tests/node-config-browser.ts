import { required } from "./test-types.ts";
import type { AdminNode } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import { A, harness } from "./harness.ts";
import { serveWorker, browserOptions } from "./worker-server.ts";

const h = await harness(2, {}, { assets: true });
const failures: string[] = [];
let browser: import("@playwright/test").Browser | undefined;
let server!: Awaited<ReturnType<typeof serveWorker>>;
try {
  server = await serveWorker({
    worker: () => h.mf,
    onError: (error) => failures.push(String(error)),
  });
  browser = await chromium.launch(browserOptions);
  const context = await browser.newContext({
    viewport: { width: 1280, height: 1000 },
  });
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === server.origin
      ? route.continue()
      : route.abort(),
  );
  await context.addCookies([
    {
      name: "xboard_session",
      value: h.tokens[0]!,
      url: server.origin,
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
  await context.addInitScript(() => {
    window.__nodeConfigCsp = [];
    document.addEventListener("securitypolicyviolation", (event) =>
      window.__nodeConfigCsp.push(event.violatedDirective),
    );
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => failures.push(error.message));
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const editor = () => page.getByLabel("节点配置（JSON）", { exact: true });
  const name = "Node custom browser";
  const all = () => h.api<AdminNode[]>(A + "/server/manage/getNodes?all=1", 1);
  await page.goto(server.origin + "/admin/servers");
  await button("添加节点").click();
  await page.getByLabel("协议类型", { exact: true }).selectOption("vless");
  await page.getByLabel("安全性", { exact: true }).selectOption("tls");
  await page.locator('[name="name"]').fill(name);
  await page.locator('[name="host"]').fill("node.example.test");
  await page.getByText("高级设置", { exact: true }).click();
  await button("编辑节点高级配置").click();
  await expect(button("提交")).toBeDisabled();
  await expect(page.locator('[name="type"]')).toBeDisabled();
  await expect(page.getByLabel("父级节点", { exact: true })).toBeDisabled();
  const invalidSecret = "never-reflect-this-private-fragment";
  await editor().fill('{"key_content":"' + invalidSecret + '",');
  await button("应用节点配置").click();
  await expect(page.getByRole("alert")).toContainText("JSON 格式错误");
  await expect(page.getByRole("alert")).not.toContainText(invalidSecret);
  await expect(button("提交")).toBeDisabled();
  await button("填入 Sing-box 出站示例").click();
  const config = JSON.parse(await editor().inputValue());
  config.cert_config = {
    cert_mode: "file",
    cert_file: "/etc/node/cert.pem",
    key_file: "/etc/node/key.pem",
  };
  await editor().fill(JSON.stringify(config));
  await button("应用节点配置").click();
  await expect(editor()).toHaveCount(0);
  await expect(button("提交")).toBeEnabled();
  await button("提交").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  let node = required((await all()).find((n) => n.name === name));
  assert.deepEqual(node.protocol_settings.node, config);
  const edit = async () => {
    const row = page.getByRole("row").filter({ hasText: name });
    await row
      .getByRole("button", { name: `操作 ${name}`, exact: true })
      .click();
    await row.getByRole("button", { name: "编辑", exact: true }).click();
  };
  await edit();
  await page.getByText("高级设置", { exact: true }).click();
  await button("编辑节点高级配置").click();
  assert.deepEqual(JSON.parse(await editor().inputValue()), config);
  await button("填入空配置").click();
  await button("取消配置修改").click();
  await button("提交").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.deepEqual(
    required((await all()).find((n) => n.id === node.id)).protocol_settings
      .node,
    config,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await edit();
  await page.getByText("高级设置", { exact: true }).click();
  await button("编辑节点高级配置").click();
  await button("填入空配置").click();
  await button("应用节点配置").click();
  await button("提交").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  node = required((await all()).find((n) => n.id === node.id));
  assert.deepEqual(node.protocol_settings.node, {
    kernel_type: "",
    custom_outbounds: [],
    custom_routes: [],
    cert_config: null,
  });
  assert.deepEqual(await page.evaluate(() => window.__nodeConfigCsp), []);
  assert.deepEqual(failures, []);
  console.log(
    "✓ Node custom editor locks unapplied drafts, redacts JSON syntax errors, preserves canceled edits and clears configuration on mobile",
  );
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}

declare global {
  interface Window {
    __nodeConfigCsp: string[];
  }
}
