import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { A, harness } from "./harness.mjs";
import { serveWorker, browserOptions } from "./worker-server.mjs";

const h = await harness(3, {}, { assets: true });
const name = "Browser SIP003";
const all = () => h.api(A + "/server/manage/getNodes?all=1", 1);
const current = async () => (await all()).find((node) => node.name === name);
const configured = {
  enabled: true,
  host: "ws.example.test",
  path: "/ws;a=b",
  tls: true,
  mux: false,
};
const defaults = { enabled: false, host: "", path: "/", tls: false, mux: true };
const options =
  "mode=websocket;host=ws.example.test;path=/ws\\;a\\=b;mux=0;tls";
let browser, server;
const failures = [];
try {
  await h.grant(2);
  server = await serveWorker({
    worker: () => h.mf,
    allowedOrigin: "https://panel.test",
    onError: (error) => failures.push(String(error)),
  });
  browser = await chromium.launch(browserOptions);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === server.origin)
      return route.continue();
    failures.push("Unexpected external request");
    return route.abort();
  });
  await context.addInitScript(() => {
    window.__sip003Csp = [];
    document.addEventListener("securitypolicyviolation", (event) =>
      window.__sip003Csp.push(event.violatedDirective),
    );
  });
  const authenticate = (uid) =>
    context.addCookies([
      {
        name: "xboard_session",
        value: h.tokens[uid - 1],
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
  await authenticate(1);
  const page = await context.newPage();
  page.on("pageerror", (error) => failures.push(error.message));
  const field = (label) => page.getByLabel(label, { exact: true });
  const button = (label) =>
    page.getByRole("button", { name: label, exact: true });
  const check = (label) =>
    page.getByRole("checkbox", { name: label, exact: true });
  const save = async () => {
    await button("保存节点").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  const edit = async () => {
    const row = page.getByRole("row").filter({ hasText: name });
    await row
      .getByRole("button", { name: `操作 ${name}`, exact: true })
      .click();
    await row.getByRole("button", { name: "编辑", exact: true }).click();
  };
  await page.goto(server.origin + "/admin/servers");
  await button("创建节点").click();
  await page.locator('[name="name"]').fill(name);
  await page.locator('[name="host"]').fill("ss.example.test");
  await page.locator('[name="type"]').selectOption("shadowsocks");
  await field("Shadowsocks 加密算法").selectOption("aes-256-gcm");
  await expect(check("启用 SIP003 WebSocket")).not.toBeChecked();
  await expect(field("SIP003 Host")).toHaveCount(0);
  await check("启用 SIP003 WebSocket").check();
  await button("保存节点").click();
  assert.equal(
    await field("SIP003 Host").evaluate((input) => input.validity.valid),
    false,
  );
  assert.equal((await all()).length, 0);
  await field("SIP003 Host").fill(configured.host);
  await field("SIP003 路径").fill("/invalid?query=1");
  await button("保存节点").click();
  await expect(page.getByRole("alert")).toContainText("SIP003");
  assert.equal((await all()).length, 0);
  await field("SIP003 路径").fill(configured.path);
  await check("使用 WSS（验证证书）").check();
  await check("启用 SIP003 多路复用").uncheck();
  await save();
  let node = await current();
  assert.deepEqual(node.protocol_settings.sip003, configured);
  assert.equal(node.protocol_settings.tls.enabled, false);
  assert.equal(node.protocol_settings.cipher, "aes-256-gcm");
  await edit();
  await expect(field("SIP003 Host")).toHaveValue(configured.host);
  await expect(field("SIP003 路径")).toHaveValue(configured.path);
  await expect(check("使用 WSS（验证证书）")).toBeChecked();
  await expect(check("启用 SIP003 多路复用")).not.toBeChecked();
  await page.setViewportSize({ width: 390, height: 844 });
  await field("SIP003 Host").scrollIntoViewIfNeeded();
  await mkdir("build/sip003-browser", { recursive: true });
  await page.screenshot({
    path: "build/sip003-browser/editor-mobile.png",
    animations: "disabled",
  });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  assert.equal(
    await page
      .getByRole("dialog")
      .evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth),
    true,
  );
  await button("取消").click();
  console.log(
    "✓ SIP003 form validation prevents invalid writes; WSS, escaped path, mux and cipher survive save/reopen at 390px",
  );

  await button("配置预览").click();
  for (const format of ["clash", "sing_box", "base64", "shadowsocks"]) {
    await field("预览格式").selectOption(format);
    await button("生成预览").click();
    await expect(page.locator("pre.preview")).toContainText(
      format === "base64" ? "ss://" : "v2ray-plugin",
    );
    const text = await page.locator("pre.preview").textContent();
    if (format === "clash") {
      const proxy = JSON.parse(text).proxies.find(
        (proxy) => proxy.type === "ss",
      );
      assert.equal(proxy.plugin, "v2ray-plugin");
      assert.deepEqual(proxy["plugin-opts"], {
        mode: "websocket",
        host: configured.host,
        path: configured.path,
        tls: true,
        mux: false,
        "skip-cert-verify": false,
      });
    } else if (format === "sing_box") {
      assert.equal(
        JSON.parse(text).outbounds.find(
          (outbound) => outbound.type === "shadowsocks",
        ).plugin_opts,
        options,
      );
    } else if (format === "shadowsocks") {
      const proxy = JSON.parse(text).servers[0];
      assert.equal(proxy.id, node.subscription_id);
      assert.equal(proxy.plugin_opts, options);
    } else
      assert.equal(
        new URL(text.trim()).searchParams.get("plugin"),
        "v2ray-plugin;" + options,
      );
  }
  await field("预览格式").selectOption("surge");
  await button("生成预览").click();
  await expect(page.getByRole("dialog")).toContainText("0 条可用节点");
  await button("关闭").click();
  await authenticate(2);
  await page.goto(server.origin + "/subscription");
  await field("包含线路").fill(name);
  const user = await h.one("SELECT token FROM v2_user WHERE id=2");
  for (const format of ["clash", "sing_box", "base64", "shadowsocks"]) {
    await field("客户端格式").selectOption(format);
    await button("生成预览").click();
    await expect(page.locator("pre.preview")).toContainText(
      format === "base64" ? "ss://" : "v2ray-plugin",
    );
    const response = await h.mf.dispatchFetch(
      "https://api.test/api/v1/client/subscribe?" +
        new URLSearchParams({ token: user.token, flag: format, filter: name }),
    );
    assert.equal(response.status, 200);
    const output = await response.text();
    if (format === "shadowsocks") {
      assert.deepEqual(
        JSON.parse(await page.locator("pre.preview").textContent()).servers,
        JSON.parse(output).servers,
      );
      const download = page.waitForEvent("download");
      await button("下载配置").click();
      assert.equal((await download).suggestedFilename(), "subscription.json");
      continue;
    }
    const expected =
      format === "base64" ? Buffer.from(output, "base64").toString() : output;
    assert.equal(
      (await page.locator("pre.preview").textContent()).trim(),
      expected.trim(),
    );
  }
  await field("客户端格式").selectOption("quantumult_x");
  await button("生成预览").click();
  await expect(page.getByText("0 条可用线路", { exact: true })).toBeVisible();
  await expect(button("下载配置")).toBeDisabled();
  assert.deepEqual(await page.evaluate(() => window.__sip003Csp), []);
  console.log(
    "✓ admin and user browser WASM agree with Worker Clash/Sing-box/URI/SIP008 servers, preserve SIP003 escapes and certificate verification, download JSON, and filter unsupported clients",
  );

  await authenticate(1);
  await page.goto(server.origin + "/admin/servers");
  await edit();
  await check("启用 SIP003 WebSocket").uncheck();
  await expect(field("SIP003 Host")).toHaveCount(0);
  await save();
  node = await current();
  assert.deepEqual(node.protocol_settings.sip003, defaults);
  assert.equal(node.protocol_settings.cipher, "aes-256-gcm");
  assert.equal(node.host, "ss.example.test");
  await edit();
  await check("启用 SIP003 WebSocket").check();
  await field("SIP003 Host").fill(configured.host);
  await field("SIP003 路径").fill(configured.path);
  await page.locator('[name="type"]').selectOption("trojan");
  await expect(check("启用 SIP003 WebSocket")).toHaveCount(0);
  await save();
  node = await current();
  assert.equal(node.type, "trojan");
  assert.deepEqual(node.protocol_settings.sip003, defaults);
  assert.deepEqual(await page.evaluate(() => window.__sip003Csp), []);
  assert.deepEqual(failures, []);
  console.log(
    "✓ disabling SIP003 preserves cipher and node address; switching protocols clears incompatible settings under production CSP",
  );
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
