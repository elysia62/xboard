import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { A, harness } from "./harness.mjs";
import { serveWorker, browserOptions } from "./worker-server.mjs";

const h = await harness(3, {}, { assets: true });

let browser, server;
const failures = [];
try {
  await h.grant(2);
  server = await serveWorker({
    worker: () => h.mf,
    allowedOrigin: "https://panel.test",
    onError: (e) => failures.push(String(e)),
  });
  browser = await chromium.launch(browserOptions);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === server.origin
      ? route.continue()
      : (failures.push("external request"), route.abort()),
  );
  await context.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) =>
      window.__csp.push(e.violatedDirective),
    );
  });
  const auth = (uid) =>
    context.addCookies([
      {
        name: "xboard_session",
        value: h.tokens[uid - 1],
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
  await auth(1);
  const page = await context.newPage();
  page.on("pageerror", (e) => failures.push(e.message));
  const field = (label) => page.getByLabel(label, { exact: true }),
    button = (label) => page.getByRole("button", { name: label, exact: true }),
    check = (label) => page.getByRole("checkbox", { name: label, exact: true });
  const list = () => h.api(A + "/server/manage/getNodes?all=1", 1);
  const get = async (name) => (await list()).find((n) => n.name === name);
  const save = async () => {
    await button("提交").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  const edit = async (name) => {
    const row = page.getByRole("row").filter({ hasText: name });
    await row
      .getByRole("button", { name: `操作 ${name}`, exact: true })
      .click();
    await row.getByRole("button", { name: "编辑", exact: true }).click();
  };
  await page.goto(server.origin + "/admin/servers");
  await button("添加节点").click();
  await page.locator('[name="name"]').fill("XHTTP browser");
  await page.locator('[name="host"]').fill("node.example.test");
  await page.locator('[name="type"]').selectOption("vmess");
  await field("传输协议").selectOption("xhttp");
  await field("服务器名称指示(SNI)").fill("reality.example.test");
  await field("XHTTP 模式").selectOption("packet-up");
  await save();
  let n = await get("XHTTP browser");
  assert.equal(n.protocol_settings.transport.kind, "xhttp");
  await edit(n.name);
  await page.locator('[name="type"]').selectOption("trojan");
  await expect(field("传输协议")).toHaveValue("xhttp");
  await expect(check("启用 VLESS 新加密")).toHaveCount(0);
  await field("安全性").selectOption("reality");
  await expect(field("传输协议")).toHaveValue("xhttp");
  await button("生成 Reality 密钥对").click();
  await expect(field("Reality 公钥")).not.toHaveValue("");
  await expect(field("传输协议")).toHaveValue("xhttp");
  await field("Reality 握手目标端口").fill("9443");
  await save();
  n = await get(n.name);
  assert.equal(n.type, "trojan");
  assert.equal(n.protocol_settings.reality_server_port, 9443);
  assert.equal(n.protocol_settings.transport.kind, "xhttp");
  assert.ok(n.protocol_settings.reality_private_key);
  await edit(n.name);
  await expect(field("Reality 握手目标端口")).toHaveValue("9443");
  await expect(field("安全性")).toHaveValue("reality");
  await page.setViewportSize({ width: 390, height: 844 });
  await field("Reality 握手目标端口").scrollIntoViewIfNeeded();
  await mkdir("build/xhttp-protocols-browser", { recursive: true });
  await page.screenshot({
    path: "build/xhttp-protocols-browser/reality-mobile.png",
    animations: "disabled",
  });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  await button("取消").click();
  await button("配置预览").click();
  await field("预览格式").selectOption("base64");
  await button("生成预览").click();
  await expect(page.locator("pre.preview")).toContainText("trojan://");
  let text = await page.locator("pre.preview").textContent();
  assert.ok(text.includes("type=xhttp"));
  assert.ok(text.includes("security=reality"));
  assert.ok(!text.includes(n.protocol_settings.reality_private_key));
  assert.ok(!text.includes("9443"));
  await field("预览格式").selectOption("clash");
  await button("生成预览").click();
  await expect(page.getByRole("dialog")).toContainText("0 条可用节点");
  await button("关闭").click();
  await auth(2);
  await page.goto(server.origin + "/subscription");
  await field("包含线路").fill(n.name);
  await field("客户端格式").selectOption("base64");
  await button("生成预览").click();
  await expect(page.locator("pre.preview")).toContainText("security=reality");
  const token = (await h.one("SELECT token FROM v2_user WHERE id=2")).token;
  const response = await h.mf.dispatchFetch(
    "https://api.test/api/v1/client/subscribe?" +
      new URLSearchParams({ token, flag: "base64", filter: n.name }),
  );
  assert.equal(
    (await page.locator("pre.preview").textContent()).trim(),
    Buffer.from(await response.text(), "base64")
      .toString()
      .trim(),
  );
  await field("客户端格式").selectOption("clash");
  await button("生成预览").click();
  await expect(button("下载配置")).toBeDisabled();
  await auth(1);
  await page.goto(server.origin + "/admin/servers");
  await edit(n.name);
  await page.locator('[name="type"]').selectOption("vless");
  await expect(field("传输协议")).toHaveValue("xhttp");
  await expect(field("安全性")).toHaveValue("reality");
  await save();
  await button("配置预览").click();
  await field("预览格式").selectOption("clash");
  await button("生成预览").click();
  await expect(page.locator("pre.preview")).toContainText('"reality-opts"');
  assert.equal(
    JSON.parse(await page.locator("pre.preview").textContent()).proxies[0]
      .network,
    "xhttp",
  );
  await button("关闭").click();
  await edit(n.name);
  await page.locator('[name="type"]').selectOption("vmess");
  await expect(field("传输协议")).toHaveValue("xhttp");
  await expect(field("Reality 公钥")).toHaveCount(0);
  await save();
  n = await get(n.name);
  assert.equal(n.protocol_settings.reality_private_key, "");
  assert.equal(n.protocol_settings.reality_server_port, 443);
  assert.equal(n.protocol_settings.tls.reality_public_key, "");
  assert.equal(n.protocol_settings.transport.kind, "xhttp");
  assert.deepEqual(await page.evaluate(() => window.__csp), []);
  assert.deepEqual(failures, []);
  console.log(
    "✓ VMess/Trojan XHTTP form, Reality key generation preserves transport, target-port reload, VLESS switch and VMess key cleanup, two browser WASM previews/HTTP consistency, capability filtering and 390px layout",
  );
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
