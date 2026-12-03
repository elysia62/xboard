import { required } from "./test-types.ts";
import type { AdminNode } from "./protocol-fixtures.ts";
import {
  openQuickSubscription,
  deliveredSubscription,
} from "./browser-subscription.ts";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { A, harness } from "./harness.ts";
import { serveWorker, browserOptions } from "./worker-server.ts";

const h = await harness(3, {}, { assets: true });
const manage = A + "/server/manage";
const name = "Browser XHTTP extra";
const all = () => h.api<AdminNode[]>(manage + "/getNodes?all=1", 1);
const current = async () =>
  required((await all()).find((node) => node.name === name));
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
const failures: string[] = [];
let browser: import("@playwright/test").Browser | undefined;
let server!: Awaited<ReturnType<typeof serveWorker>>;
try {
  await h.grant(2);
  server = await serveWorker({
    worker: () => h.mf,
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
  const authenticate = (token: string) =>
    context.addCookies([
      {
        name: "xboard_session",
        value: token,
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
  await authenticate(h.tokens[0]!);
  const page = await context.newPage();
  page.on("pageerror", (error) => failures.push(error.message));
  const field = (label: string) => page.getByLabel(label, { exact: true });
  const button = (label: string) =>
    page.getByRole("button", { name: label, exact: true });
  const save = async () => {
    await button("提交").click();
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
  const applyExtra = async (value: unknown) => {
    await field("XHTTP extra（JSON）").fill(JSON.stringify(value));
    await button("应用 XHTTP 高级选项").click();
    await expect(field("XHTTP extra（JSON）")).toHaveCount(0);
  };

  await page.goto(server.origin + "/admin/servers");
  await button("添加节点").click();
  await page.getByLabel("协议类型", { exact: true }).selectOption("vless");
  await page.locator('[name="name"]').fill(name);
  await page.locator('[name="host"]').fill("upload.example.test");
  await field("安全性").selectOption("tls");
  await field("传输协议").selectOption("xhttp");
  await field("HTTP 传输路径").fill("/upload");
  await field("XHTTP 模式").selectOption("packet-up");
  await editExtra();
  await expect(button("提交")).toBeDisabled();
  await expect(page.locator('[name="type"]')).toBeDisabled();
  await expect(field("父级节点")).toBeDisabled();
  await expect(field("传输协议")).toBeDisabled();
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
    await expect(button("提交")).toBeDisabled();
    assert.equal((await all()).length, 0);
  }
  await button("取消 XHTTP 编辑").click();
  await expect(button("提交")).toBeEnabled();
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
    required(node.protocol_settings.transport.extra.downloadSettings).address,
    download.address,
  );
  assert.equal(
    required(
      required(node.protocol_settings.transport.extra.downloadSettings)
        .tlsSettings,
    ).allowInsecure,
    false,
  );
  assert.equal(
    required(
      required(node.protocol_settings.transport.extra.downloadSettings)
        .tlsSettings,
    ).fingerprint,
    "unsafe",
  );
  assert.deepEqual(
    required(
      required(node.protocol_settings.transport.extra.downloadSettings)
        .tlsSettings,
    ).alpn,
    ["http/1.1"],
  );
  await button("配置预览").click();
  await field("预览格式").selectOption("base64");
  await button("生成预览").click();
  await expect(page.locator("pre.preview")).toContainText("vless://");
  const adminUri = new URL(
    required(await page.locator("pre.preview").textContent()).trim(),
  );
  assert.deepEqual(
    JSON.parse(required(adminUri.searchParams.get("extra"))),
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

  await authenticate(h.tokens[1]!);
  const link = await openQuickSubscription(page, server.origin);
  const output = await deliveredSubscription(page, link, {
    flag: "base64",
    filter: name,
  });
  const uri = Buffer.from(await output.text(), "base64")
    .toString()
    .trim();
  assert.match(uri, /^vless:\/\//);
  assert.deepEqual(
    JSON.parse(required(new URL(uri).searchParams.get("extra"))),
    node.protocol_settings.transport.extra,
  );
  await deliveredSubscription(
    page,
    link,
    { flag: "sing_box", filter: name },
    422,
  );
  assert.deepEqual(await page.evaluate(() => window.__xhttpCsp), []);

  await authenticate(h.tokens[0]!);
  await page.goto(server.origin + "/admin/servers");
  await edit();
  await field("传输协议").selectOption("ws");
  await expect(button("编辑 XHTTP 高级选项")).toHaveCount(0);
  await save();
  node = await current();
  assert.deepEqual(node.protocol_settings.transport.extra, {});
  await edit();
  await field("传输协议").selectOption("xhttp");
  await editExtra();
  await applyExtra(basic);
  await page.locator('[name="type"]').selectOption("trojan");
  await expect(button("编辑 XHTTP 高级选项")).toBeVisible();
  await save();
  node = await current();
  assert.equal(node.protocol_settings.transport.kind, "xhttp");
  assert.deepEqual(node.protocol_settings.transport.extra, normalized);
  await edit();
  await page.locator('[name="type"]').selectOption("shadowsocks");
  await expect(button("编辑 XHTTP 高级选项")).toHaveCount(0);
  await save();
  node = await current();
  assert.equal(node.protocol_settings.transport.kind, "tcp");
  assert.deepEqual(node.protocol_settings.transport.extra, {});
  assert.deepEqual(await page.evaluate(() => window.__xhttpCsp), []);
  assert.deepEqual(failures, []);
  console.log(
    "✓ user browser URI matches Worker output, unsupported profiles remain empty, Trojan retains XHTTP extras and Shadowsocks clears them under production CSP",
  );
  console.log("Advanced XHTTP browser regression passed.");
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}

declare global {
  interface Window {
    __xhttpCsp: string[];
  }
}
