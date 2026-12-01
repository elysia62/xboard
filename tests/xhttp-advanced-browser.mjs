import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { A, harness } from "./harness.mjs";
import { serveWorker, browserOptions } from "./worker-server.mjs";

const h = await harness(3, {}, { assets: true });
const manage = A + "/server/manage";
const name = "Browser XHTTP extra";
const all = () => h.api(manage + "/getNodes?all=1", 1);
const current = async () => (await all()).find((node) => node.name === name);
const basic = {
  headers: { "X-Client-Flavor": "fixture" },
  xPaddingBytes: "100-200",
  noGRPCHeader: true,
  scMaxEachPostBytes: 1000000,
  scMinPostsIntervalMs: "30-60",
  xmux: { maxConcurrency: 4 },
};
const download = {
  address: "download.example.test",
  port: 8443,
  network: "xhttp",
  security: "tls",
  tlsSettings: {
    serverName: "download-cert.example.test",
    allowInsecure: false,
    alpn: ["http/1.1"],
    fingerprint: "unsafe",
  },
  xhttpSettings: {
    path: "/download",
    host: "front.example.test",
  },
};
const failures = [];
let browser, server;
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
    if (new URL(route.request().url()).origin !== server.origin) {
      failures.push("Unexpected external browser request");
      return route.abort();
    }
    return route.continue();
  });
  await context.addInitScript(() => {
    window.__xhttpCsp = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__xhttpCsp.push(event.violatedDirective);
    });
  });
  const authenticate = (token) =>
    context.addCookies([
      {
        name: "xboard_session",
        value: token,
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
  await authenticate(h.tokens[0]);
  const page = await context.newPage();
  page.on("pageerror", (error) => failures.push(error.message));
  const field = (label) => page.getByLabel(label, { exact: true });
  const button = (label) =>
    page.getByRole("button", { name: label, exact: true });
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
  const editExtra = async () => {
    await button("编辑 XHTTP 高级选项").click();
  };
  const applyExtra = async (value) => {
    await field("XHTTP extra（JSON）").fill(JSON.stringify(value));
    await button("应用 XHTTP 高级选项").click();
    await expect(field("XHTTP extra（JSON）")).toHaveCount(0);
  };

  await page.goto(server.origin + "/admin/servers");
  await button("创建节点").click();
  await page.locator('[name="name"]').fill(name);
  await page.locator('[name="host"]').fill("upload.example.test");
  await field("传输方式").selectOption("xhttp");
  await field("HTTP 传输路径").fill("/upload");
  await field("XHTTP 模式").selectOption("packet-up");
  await editExtra();
  await expect(button("保存节点")).toBeDisabled();
  await expect(page.locator('[name="type"]')).toBeDisabled();
  await expect(field("父节点 / 线路别名")).toBeDisabled();
  await expect(field("传输方式")).toBeDisabled();
  await expect(button("高级 JSON")).toBeDisabled();
  for (const value of [
    "{",
    JSON.stringify({ privateKey: "not-a-key" }),
    JSON.stringify({ headers: { Host: "hidden.example.test" } }),
    JSON.stringify({ xPaddingBytes: "200-100" }),
    JSON.stringify({
      downloadSettings: {
        ...download,
        tlsSettings: { ...download.tlsSettings, privateKey: "not-a-key" },
      },
    }),
    JSON.stringify({
      downloadSettings: {
        ...download,
        tlsSettings: { ...download.tlsSettings, fingerprint: "chrome" },
      },
    }),
    JSON.stringify({
      downloadSettings: {
        ...download,
        tlsSettings: { ...download.tlsSettings, allowInsecure: true },
      },
    }),
  ]) {
    await field("XHTTP extra（JSON）").fill(value);
    await button("应用 XHTTP 高级选项").click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(button("保存节点")).toBeDisabled();
    assert.equal((await all()).length, 0);
  }
  await button("取消 XHTTP 编辑").click();
  await expect(button("保存节点")).toBeEnabled();
  await editExtra();
  await expect(field("XHTTP extra（JSON）")).toHaveValue("{}");
  await button("填入基础示例").click();
  assert.equal(
    JSON.parse(await field("XHTTP extra（JSON）").inputValue()).xPaddingBytes,
    "100-1000",
  );
  await applyExtra(basic);
  await editExtra();
  const normalized = JSON.parse(
    await field("XHTTP extra（JSON）").inputValue(),
  );
  assert.equal(normalized.scMaxEachPostBytes, "1000000");
  assert.equal(normalized.xmux.maxConcurrency, "4");
  await button("取消 XHTTP 编辑").click();
  await save();
  let node = await current();
  assert.deepEqual(node.protocol_settings.transport.extra, normalized);
  console.log(
    "✓ strict XHTTP JSON editing locks surrounding controls, rejects malformed/private/reserved fields without writes, preserves cancellation and normalizes ranges before save",
  );

  await edit();
  await field("XHTTP 模式").selectOption("stream-one");
  await editExtra();
  await field("XHTTP extra（JSON）").fill(
    JSON.stringify({ ...basic, downloadSettings: download }),
  );
  await button("应用 XHTTP 高级选项").click();
  await expect(page.getByRole("alert")).toContainText("stream-one");
  await button("取消 XHTTP 编辑").click();
  await field("XHTTP 模式").selectOption("packet-up");
  await editExtra();
  await button("填入独立下载示例").click();
  const example = JSON.parse(await field("XHTTP extra（JSON）").inputValue());
  assert.equal(example.downloadSettings.tlsSettings.allowInsecure, false);
  await applyExtra({ ...basic, downloadSettings: download });
  await save();
  node = await current();
  assert.equal(
    node.protocol_settings.transport.extra.downloadSettings.address,
    download.address,
  );
  assert.equal(
    node.protocol_settings.transport.extra.downloadSettings.tlsSettings
      .allowInsecure,
    false,
  );
  assert.equal(
    node.protocol_settings.transport.extra.downloadSettings.tlsSettings
      .fingerprint,
    "unsafe",
  );
  assert.deepEqual(
    node.protocol_settings.transport.extra.downloadSettings.tlsSettings.alpn,
    ["http/1.1"],
  );
  await button("配置预览").click();
  await field("预览格式").selectOption("base64");
  await button("生成预览").click();
  await expect(page.locator("pre.preview")).toContainText("vless://");
  const adminUri = new URL(
    (await page.locator("pre.preview").textContent()).trim(),
  );
  assert.deepEqual(
    JSON.parse(adminUri.searchParams.get("extra")),
    node.protocol_settings.transport.extra,
  );
  await field("预览格式").selectOption("clash");
  await button("生成预览").click();
  await expect(page.getByRole("dialog")).toContainText("0 条可用节点");
  await button("关闭").click();

  await page.setViewportSize({ width: 390, height: 844 });
  await edit();
  await editExtra();
  await expect(field("XHTTP extra（JSON）")).toHaveValue(
    /download\.example\.test/,
  );
  await field("XHTTP extra（JSON）").scrollIntoViewIfNeeded();
  await mkdir("build/xhttp-advanced-browser", { recursive: true });
  await page.screenshot({
    path: "build/xhttp-advanced-browser/extra-mobile.png",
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
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
    true,
  );
  await button("取消 XHTTP 编辑").click();
  await button("关闭").click();
  console.log(
    "✓ split download settings reject stream-one and browser fingerprints with HTTP/1.1-only, retain certificate verification with standard TLS, survive edit/reopen and reach admin browser URI preview at 390px",
  );

  await authenticate(h.tokens[1]);
  await page.goto(server.origin + "/subscription");
  await field("包含线路").fill(name);
  await field("客户端格式").selectOption("base64");
  await button("生成预览").click();
  await expect(page.locator("pre.preview")).toContainText("vless://");
  const user = await h.one("SELECT token FROM v2_user WHERE id=2");
  const response = await h.mf.dispatchFetch(
    `https://api.test/api/v1/client/subscribe?token=${user.token}&flag=base64&filter=${encodeURIComponent(name)}`,
  );
  assert.equal(response.status, 200);
  const workerText = Buffer.from(await response.text(), "base64")
    .toString()
    .trim();
  assert.equal(
    (await page.locator("pre.preview").textContent()).trim(),
    workerText,
  );
  assert.deepEqual(
    JSON.parse(new URL(workerText).searchParams.get("extra")),
    node.protocol_settings.transport.extra,
  );
  await field("客户端格式").selectOption("sing_box");
  await button("生成预览").click();
  await expect(page.getByText("0 条可用线路", { exact: true })).toBeVisible();
  await expect(button("下载配置")).toBeDisabled();
  assert.deepEqual(await page.evaluate(() => window.__xhttpCsp), []);

  await authenticate(h.tokens[0]);
  await page.goto(server.origin + "/admin/servers");
  await edit();
  await field("传输方式").selectOption("ws");
  await expect(button("编辑 XHTTP 高级选项")).toHaveCount(0);
  await save();
  node = await current();
  assert.deepEqual(node.protocol_settings.transport.extra, {});
  await edit();
  await field("传输方式").selectOption("xhttp");
  await editExtra();
  await applyExtra(basic);
  await page.locator('[name="type"]').selectOption("trojan");
  await expect(button("编辑 XHTTP 高级选项")).toHaveCount(0);
  await save();
  node = await current();
  assert.equal(node.protocol_settings.transport.kind, "tcp");
  assert.deepEqual(node.protocol_settings.transport.extra, {});
  assert.deepEqual(await page.evaluate(() => window.__xhttpCsp), []);
  assert.deepEqual(failures, []);
  console.log(
    "✓ user browser URI matches Worker output, unsupported profiles remain empty, and transport/protocol switches clear XHTTP extras under production CSP",
  );
  console.log("Advanced XHTTP browser regression passed.");
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
