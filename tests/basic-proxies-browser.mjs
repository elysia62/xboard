import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { A, harness } from "./harness.mjs";
import { serveWorker, browserOptions } from "./worker-server.mjs";

const h = await harness(3, {}, { assets: true });
const all = () => h.api(A + "/server/manage/getNodes?all=1", 1);
const current = async (name) =>
  (await all()).find((node) => node.name === name);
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
  const selectType = (type) => page.locator('[name="type"]').selectOption(type);
  const save = async () => {
    await button("保存节点").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  const edit = async (name) => {
    const row = page.getByRole("row").filter({ hasText: name });
    await row
      .getByRole("button", { name: `操作 ${name}`, exact: true })
      .click();
    await row.getByRole("button", { name: "编辑", exact: true }).click();
  };
  const create = async (name, host) => {
    await button("创建节点").click();
    await page.locator('[name="name"]').fill(name);
    await page.locator('[name="host"]').fill(host);
  };
  const cleanNativeSettings = (settings) => {
    assert.deepEqual(settings.transport, {
      kind: "tcp",
      path: "/",
      host: "",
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
  await field("传输方式").selectOption("ws");
  await field("WebSocket 路径").fill("/discard-this-transport");
  await check("启用 ECH").check();
  await check("启用 VLESS 新加密").check();
  await selectType("socks");
  await expect(check("启用 ECH")).toHaveCount(0);
  await expect(check("启用 VLESS 新加密")).toHaveCount(0);
  await expect(field("传输方式")).toHaveCount(0);
  await expect(field("TLS 指纹")).toHaveCount(0);
  await field("TLS 服务器名称（SNI）").fill("remove.example.test");
  await check("跳过证书验证").check();
  await check("启用 TLS").uncheck();
  await save();
  let node = await current("SOCKS plain");
  cleanNativeSettings(node.protocol_settings);
  assert.equal(node.protocol_settings.tls.enabled, false);
  assert.equal(node.protocol_settings.tls.server_name, "");
  assert.equal(node.protocol_settings.tls.insecure, false);
  await edit("SOCKS plain");
  await expect(check("启用 TLS")).not.toBeChecked();
  await button("取消").click();

  await create("SOCKS TLS", "tls-socks.example.test");
  await selectType("socks");
  await field("TLS 服务器名称（SNI）").fill("tls-socks.example.test");
  await save();
  await create("HTTP plain", "http.example.test");
  await selectType("http");
  await check("启用 TLS").uncheck();
  await save();
  await create("HTTPS", "https.example.test");
  await check("启用 Reality").check();
  await button("生成 Reality 密钥对").click();
  await expect(field("Reality 私钥")).not.toHaveValue("");
  await selectType("http");
  await expect(field("Reality 私钥")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toContainText("只代理 TCP");
  await field("TLS 服务器名称（SNI）").fill("cert.example.test");
  await save();
  node = await current("HTTPS");
  cleanNativeSettings(node.protocol_settings);
  assert.equal(node.protocol_settings.tls.enabled, true);
  await edit("HTTPS");
  await expect(field("TLS 服务器名称（SNI）")).toHaveValue("cert.example.test");
  await button("取消").click();
  await edit("SOCKS TLS");
  await expect(field("TLS 服务器名称（SNI）")).toHaveValue(
    "tls-socks.example.test",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await field("TLS 服务器名称（SNI）").scrollIntoViewIfNeeded();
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
    await page.locator("pre.preview").textContent(),
  ).proxies;
  assert.deepEqual(
    adminProxies.map((proxy) => proxy.type),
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
    await page.locator("pre.preview").textContent(),
  ).outbounds.filter((outbound) => ["socks", "http"].includes(outbound.type));
  assert.deepEqual(
    adminOutbounds.map((outbound) => outbound.type),
    ["socks", "http", "http"],
  );
  await expect(page.getByRole("dialog")).toContainText("3 条可用节点");
  await button("关闭").click();
  await authenticate(2);
  await page.goto(server.origin + "/node");
  await expect(
    page.locator("article.user-node-row").filter({ hasText: "SOCKS plain" }),
  ).toContainText("SOCKS5");
  await expect(
    page
      .locator("article.user-node-row")
      .filter({ hasText: "HTTPS" })
      .locator(".badge"),
  ).toHaveText("HTTPS");
  await expect(
    page
      .locator("article.user-node-row")
      .filter({ hasText: "HTTP plain" })
      .locator(".badge"),
  ).toHaveText("HTTP");
  await page.goto(server.origin + "/subscription");
  const user = await h.one("SELECT token,uuid FROM v2_user WHERE id=2");
  const previewMatchesWorker = async (type, format, expectedCount) => {
    await field("协议筛选").selectOption(type);
    await field("客户端格式").selectOption(format);
    const url = new URL(await field("订阅链接").inputValue());
    assert.equal(url.searchParams.get("types"), type);
    assert.equal(url.searchParams.get("flag"), format);
    await button("生成预览").click();
    await expect(
      page.getByText(expectedCount + " 条可用线路", { exact: true }),
    ).toBeVisible();
    const response = await h.mf.dispatchFetch(
      "https://api.test/api/v1/client/subscribe?" +
        new URLSearchParams({ token: user.token, flag: format, types: type }),
    );
    assert.equal(response.status, 200);
    const output = await response.text(),
      expected = ["base64", "quantumult_x"].includes(format)
        ? Buffer.from(output, "base64").toString()
        : output;
    assert.equal(
      (await page.locator("pre.preview").textContent()).trim(),
      expected.trim(),
    );
    if (["clash", "sing_box"].includes(format)) {
      const parsed = JSON.parse(expected),
        proxies = (parsed.proxies ?? parsed.outbounds).filter((proxy) =>
          ["socks5", "socks", "http"].includes(proxy.type),
        );
      for (const proxy of proxies) {
        assert.equal(proxy.username, user.uuid);
        assert.equal(proxy.password, user.uuid);
      }
    }
  };
  await previewMatchesWorker("socks", "clash", 2);
  await previewMatchesWorker("socks", "sing_box", 1);
  await previewMatchesWorker("socks", "base64", 1);
  await previewMatchesWorker("http", "clash", 2);
  await previewMatchesWorker("http", "sing_box", 2);
  await previewMatchesWorker("http", "base64", 2);
  await field("协议筛选").selectOption("");
  assert.equal(
    new URL(await field("订阅链接").inputValue()).searchParams.has("types"),
    false,
  );
  assert.deepEqual(await page.evaluate(() => window.__proxyCsp), []);
  console.log(
    "✓ administrator and user WASM previews match Worker output, preserve per-user credentials and filter unsupported TLS configurations; protocol filters update both URLs and previews",
  );

  await authenticate(1);
  await page.goto(server.origin + "/admin/servers");
  await edit("SOCKS TLS");
  assert.deepEqual(
    await page
      .locator('[name="type"] option')
      .evaluateAll((options) => options.map((o) => o.value)),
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
  await expect(field("传输方式")).toBeVisible();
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
