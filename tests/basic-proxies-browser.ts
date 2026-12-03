import { required } from "./test-types.ts";
import type { AdminNode, UserCredential } from "./protocol-fixtures.ts";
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
const all = () => h.api<AdminNode[]>(A + "/server/manage/getNodes?all=1", 1);
const current = async (name: string) =>
  required((await all()).find((node) => node.name === name));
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
    if (new URL(route.request().url()).origin === server.origin)
      return route.continue();
    failures.push("Unexpected external request");
    return route.abort();
  });
  await context.addInitScript(() => {
    window.__proxyCsp = [];
    document.addEventListener("securitypolicyviolation", (event) =>
      window.__proxyCsp.push(event.violatedDirective),
    );
  });
  const authenticate = (uid: number) =>
    context.addCookies([
      {
        name: "xboard_session",
        value: h.tokens[uid - 1]!,
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
  await authenticate(1);
  const page = await context.newPage();
  page.on("pageerror", (error) => failures.push(error.message));
  const field = (label: string) => page.getByLabel(label, { exact: true });
  const button = (label: string) =>
    page.getByRole("button", { name: label, exact: true });
  const check = (label: string) =>
    page.getByRole("checkbox", { name: label, exact: true });
  const selectType = (type: string) =>
    page.locator('[name="type"]').selectOption(type);
  const save = async () => {
    await button("提交").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  const edit = async (name: string) => {
    const row = page.getByRole("row").filter({ hasText: name });
    const trigger = row.getByRole("button", {
      name: `操作 ${name}`,
      exact: true,
    });
    await trigger.scrollIntoViewIfNeeded();
    await expect(trigger).toBeInViewport();
    await trigger.click();
    await page
      .locator(".admin-row-actions:popover-open")
      .getByRole("button", { name: "编辑", exact: true })
      .click();
  };
  const create = async (name: string, host: string) => {
    await button("添加节点").click();
    await page.locator('[name="name"]').fill(name);
    await page.locator('[name="host"]').fill(host);
  };
  const cleanNativeSettings = (
    settings: import("../packages/api-client/src/index.ts").ProtocolSettings,
  ) => {
    assert.deepEqual(settings.transport, {
      kind: "tcp",
      path: "/",
      host: "",
      hosts: [],
      service_name: "",
      max_early_data: 0,
      early_data_header_name: "",
      mode: "auto",
      extra: {},
    });
    assert.equal(settings.flow, "");
    assert.equal(settings.reality_private_key, "");
    assert.equal(settings.reality_server_port, 443);
    assert.equal(settings.ech_private_key, "");
    assert.equal(settings.tls.reality_public_key, "");
    assert.equal(settings.tls.reality_short_id, "");
    assert.equal(settings.tls.fingerprint, "");
    assert.deepEqual(settings.tls.alpn, []);
    assert.deepEqual(settings.tls.ech, {
      enabled: false,
      config: "",
      query_server_name: "",
    });
    assert.deepEqual(settings.encryption, {
      enabled: false,
      encryption: "",
      decryption: "",
    });
    assert.equal(settings.sip003.enabled, false);
  };
  await page.goto(server.origin + "/admin/servers");
  await create("SOCKS plain", "socks.example.test");
  await selectType("vless");
  await field("传输协议").selectOption("ws");
  await field("WebSocket 路径").fill("/discard-this-transport");
  await check("启用 ECH").check();
  await check("VLESS Encryption").check();
  await selectType("socks");
  await expect(check("启用 ECH")).toHaveCount(0);
  await expect(check("VLESS Encryption")).toHaveCount(0);
  await expect(field("传输协议")).toHaveCount(0);
  await expect(field("客户端指纹")).toHaveCount(0);
  await field("服务器名称指示(SNI)").fill("remove.example.test");
  await check("允许不安全连接").check();
  await field("安全性").selectOption("none");
  await save();
  let node = await current("SOCKS plain");
  cleanNativeSettings(node.protocol_settings);
  assert.equal(node.protocol_settings.tls.enabled, false);
  assert.equal(node.protocol_settings.tls.server_name, "");
  assert.equal(node.protocol_settings.tls.insecure, false);
  await edit("SOCKS plain");
  await expect(field("安全性")).toHaveValue("none");
  await button("取消").click();

  await create("SOCKS TLS", "tls-socks.example.test");
  await selectType("socks");
  await field("安全性").selectOption("tls");
  await field("服务器名称指示(SNI)").fill("tls-socks.example.test");
  await save();
  await create("HTTP plain", "http.example.test");
  await selectType("http");
  await field("安全性").selectOption("none");
  await save();
  await create("HTTPS", "https.example.test");
  await selectType("vless");
  await field("安全性").selectOption("reality");
  await button("生成 Reality 密钥对").click();
  await expect(field("私钥(Private key)")).not.toHaveValue("");
  await selectType("http");
  await expect(field("私钥(Private key)")).toHaveCount(0);
  await field("服务器名称指示(SNI)").fill("cert.example.test");
  await save();
  node = await current("HTTPS");
  cleanNativeSettings(node.protocol_settings);
  assert.equal(node.protocol_settings.tls.enabled, true);
  await edit("HTTPS");
  await expect(field("服务器名称指示(SNI)")).toHaveValue("cert.example.test");
  await button("取消").click();
  await edit("SOCKS TLS");
  await expect(field("服务器名称指示(SNI)")).toHaveValue(
    "tls-socks.example.test",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await field("服务器名称指示(SNI)").scrollIntoViewIfNeeded();
  await mkdir("build/basic-proxies-browser", { recursive: true });
  await page.screenshot({
    path: "build/basic-proxies-browser/socks-mobile.png",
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
    "✓ SOCKS5/HTTP/HTTPS forms save and reopen; type changes clear incompatible settings and fit 390px",
  );

  await button("配置预览").click();
  await button("生成预览").click();
  await expect(page.locator("pre.preview")).toContainText('"socks5"');
  const adminProxies = JSON.parse(
    required(await page.locator("pre.preview").textContent()),
  ).proxies;
  assert.deepEqual(
    adminProxies.map(
      (proxy: import("./protocol-fixtures.ts").ClientProxy) => proxy.type,
    ),
    ["socks5", "socks5", "http", "http"],
  );
  for (const proxy of adminProxies) {
    assert.equal(proxy.username, "00000000-0000-4000-8000-000000000000");
    assert.equal(proxy.password, proxy.username);
  }
  await field("预览格式").selectOption("sing_box");
  await button("生成预览").click();
  await expect(page.locator("pre.preview")).toContainText('"outbounds"');
  const adminOutbounds = JSON.parse(
    required(await page.locator("pre.preview").textContent()),
  ).outbounds.filter((outbound: import("./protocol-fixtures.ts").ClientProxy) =>
    ["socks", "http"].includes(outbound.type),
  );
  assert.deepEqual(
    adminOutbounds.map(
      (outbound: import("./protocol-fixtures.ts").ClientProxy) => outbound.type,
    ),
    ["socks", "http", "http"],
  );
  await expect(page.getByRole("dialog")).toContainText("3 条可用节点");
  await button("关闭").click();
  await authenticate(2);
  await page.goto(server.origin + "/node");
  for (const name of ["SOCKS plain", "HTTPS", "HTTP plain"]) {
    const row = page.locator(".node-status-row").filter({ hasText: name });
    await expect(row).toBeVisible();
    await expect(row.locator('[role="cell"]')).toHaveCount(4);
    await expect(row).toContainText("1 x");
  }
  const link = await openQuickSubscription(page, server.origin);
  const user = await h.one<UserCredential>(
    "SELECT uuid FROM v2_user WHERE id=2",
  );
  for (const [type, format, count] of [
    ["socks", "clash", 2],
    ["socks", "sing_box", 1],
    ["socks", "base64", 1],
    ["http", "clash", 2],
    ["http", "sing_box", 2],
    ["http", "base64", 2],
  ] as const) {
    const response = await deliveredSubscription(page, link, {
      types: type,
      flag: format,
    });
    if (format === "base64") {
      const lines = Buffer.from(await response.text(), "base64")
        .toString()
        .trim()
        .split(/\r?\n/)
        .filter(
          (line: string) =>
            !decodeURIComponent(new URL(line).hash.slice(1)).startsWith(
              "过滤掉",
            ),
        );
      assert.equal(lines.length, count);
    } else {
      const profile = await response.json();
      const proxies = (profile.proxies ?? profile.outbounds).filter(
        (proxy: import("./protocol-fixtures.ts").ClientProxy) =>
          ["socks5", "socks", "http"].includes(proxy.type) &&
          !required(proxy.name ?? proxy.tag).startsWith("过滤掉"),
      );
      assert.equal(
        proxies.length,
        count,
        `${type}/${format}: ${proxies.map((proxy: import("./protocol-fixtures.ts").ClientProxy) => proxy.name ?? proxy.tag).join(", ")}`,
      );
      for (const proxy of proxies) {
        assert.equal(proxy.username, required(user).uuid);
        assert.equal(proxy.password, required(user).uuid);
      }
    }
  }
  assert.deepEqual(await page.evaluate(() => window.__proxyCsp), []);
  console.log(
    "✓ administrator preview and subscriber profiles preserve per-user credentials and filter unsupported TLS configurations",
  );

  await authenticate(1);
  await page.goto(server.origin + "/admin/servers");
  await edit("SOCKS TLS");
  assert.deepEqual(
    await page
      .locator('[name="type"] option')
      .evaluateAll((options) =>
        options.map((o) => (o as HTMLOptionElement).value),
      ),
    [
      "vmess",
      "vless",
      "trojan",
      "shadowsocks",
      "hysteria2",
      "tuic",
      "anytls",
      "naive",
      "socks",
      "http",
    ],
  );
  await selectType("vless");
  await expect(field("传输协议")).toBeVisible();
  await save();
  node = await current("SOCKS TLS");
  assert.equal(node.type, "vless");
  assert.equal(node.host, "tls-socks.example.test");
  assert.deepEqual(failures, []);
  console.log(
    "✓ Exactly ten protocol options; switching back to VLESS preserves node address",
  );
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}

declare global {
  interface Window {
    __proxyCsp: string[];
  }
}
