import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { A, harness } from "./harness.mjs";
import { serveWorker, browserOptions } from "./worker-server.mjs";

const h = await harness(3, {}, { assets: true });
const all = () => h.api(A + "/server/manage/getNodes?all=1", 1);
const current = async (name) =>
  (await all()).find((node) => node.name === name);
const defaults = { transport: "TCP", traffic_pattern: "" };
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
  const edit = (name) =>
    page
      .getByRole("row")
      .filter({ hasText: name })
      .getByRole("button", { name: "编辑", exact: true })
      .click();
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
  await create("HTTP TLS", "http.example.test");
  await check("启用 Reality").check();
  await button("生成 Reality 密钥对").click();
  await expect(field("Reality 私钥")).not.toHaveValue("");
  await field("Reality 握手目标端口").fill("8443");
  await selectType("http");
  await expect(field("Reality 私钥")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toContainText("只代理 TCP");
  await field("TLS 服务器名称（SNI）").fill("cert.example.test");
  await save();
  node = await current("HTTP TLS");
  cleanNativeSettings(node.protocol_settings);
  assert.equal(node.protocol_settings.tls.server_name, "cert.example.test");
  await edit("HTTP TLS");
  await expect(field("TLS 服务器名称（SNI）")).toHaveValue("cert.example.test");
  await button("取消").click();

  await create("Mieru UDP", "mieru.example.test");
  await selectType("shadowsocks");
  await check("启用 SIP003 WebSocket").check();
  await field("SIP003 Host").fill("discard.example.test");
  await selectType("mieru");
  await expect(check("启用 TLS")).toHaveCount(0);
  await expect(check("启用 SIP003 WebSocket")).toHaveCount(0);
  await field("Mieru 传输").selectOption("UDP");
  for (const invalid of ['{"seed":1}', "%%%%", "CA=="]) {
    await field("流量特征编码").fill(invalid);
    await button("保存节点").click();
    await expect(page.getByRole("alert")).toContainText("流量特征");
    assert.equal(await current("Mieru UDP"), undefined);
  }
  await field("流量特征编码").fill("CAE=");
  await save();
  node = await current("Mieru UDP");
  cleanNativeSettings(node.protocol_settings);
  assert.deepEqual(node.protocol_settings.mieru, {
    transport: "UDP",
    traffic_pattern: "CAE=",
  });
  assert.equal(node.protocol_settings.tls.enabled, false);
  await edit("Mieru UDP");
  await expect(field("Mieru 传输")).toHaveValue("UDP");
  await expect(field("流量特征编码")).toHaveValue("CAE=");
  await page.setViewportSize({ width: 390, height: 844 });
  await field("Mieru 传输").scrollIntoViewIfNeeded();
  await mkdir("build/proxy-protocols-browser", { recursive: true });
  await page.screenshot({
    path: "build/proxy-protocols-browser/mieru-mobile.png",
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
    "✓ SOCKS/HTTP/Mieru forms save and reopen; type changes clear incompatible transport, Reality, ECH, encryption and SIP003; Mieru rejects malformed patterns and fits 390px",
  );

  await button("配置预览").click();
  await button("生成预览").click();
  await expect(page.locator("pre.preview")).toContainText('"mieru"');
  const adminProxies = JSON.parse(
    await page.locator("pre.preview").textContent(),
  ).proxies;
  assert.deepEqual(
    adminProxies.map((proxy) => proxy.type),
    ["socks5", "socks5", "http", "mieru"],
  );
  for (const proxy of adminProxies) {
    assert.equal(proxy.username, "00000000-0000-4000-8000-000000000000");
    assert.equal(proxy.password, proxy.username);
  }
  assert.equal(
    adminProxies.find((proxy) => proxy.type === "mieru").transport,
    "UDP",
  );
  assert.equal(
    adminProxies.find((proxy) => proxy.type === "mieru")["traffic-pattern"],
    "CAE=",
  );
  assert.equal(
    Object.hasOwn(
      adminProxies.find((proxy) => proxy.type === "http"),
      "udp",
    ),
    false,
  );
  assert.equal(
    adminProxies.find((proxy) => proxy.type === "http").sni,
    "cert.example.test",
  );
  await field("预览格式").selectOption("sing_box");
  await button("生成预览").click();
  await expect(page.locator("pre.preview")).toContainText('"outbounds"');
  const adminOutbounds = JSON.parse(
    await page.locator("pre.preview").textContent(),
  ).outbounds.filter((outbound) =>
    ["socks", "http", "mieru"].includes(outbound.type),
  );
  assert.deepEqual(
    adminOutbounds.map((outbound) => outbound.type),
    ["socks", "http"],
  );
  await expect(page.getByRole("dialog")).toContainText("2 条可用节点");
  await button("关闭").click();
  await authenticate(2);
  await page.goto(server.origin + "/subscription");
  await expect(
    page.locator("article.node-card").filter({ hasText: "SOCKS plain" }),
  ).toContainText("SOCKS5");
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
          ["socks5", "socks", "http", "mieru"].includes(proxy.type),
        );
      for (const proxy of proxies) {
        assert.equal(proxy.username, user.uuid);
        assert.equal(proxy.password, user.uuid);
      }
    }
  };
  await previewMatchesWorker("socks", "clash", 2);
  await previewMatchesWorker("socks", "sing_box", 1);
  await previewMatchesWorker("http", "clash", 1);
  await previewMatchesWorker("http", "sing_box", 1);
  await previewMatchesWorker("http", "base64", 1);
  await previewMatchesWorker("mieru", "clash", 1);
  await field("客户端格式").selectOption("sing_box");
  await button("生成预览").click();
  await expect(page.getByText("0 条可用线路", { exact: true })).toBeVisible();
  await expect(button("下载配置")).toBeDisabled();
  await field("协议筛选").selectOption("");
  assert.equal(
    new URL(await field("订阅链接").inputValue()).searchParams.has("types"),
    false,
  );
  assert.deepEqual(await page.evaluate(() => window.__proxyCsp), []);
  console.log(
    "✓ administrator and user WASM previews match Worker output, preserve per-user credentials and filter unsupported TLS/Mieru configurations; protocol filters update both URLs and previews",
  );

  await authenticate(1);
  await page.goto(server.origin + "/admin/servers");
  await edit("Mieru UDP");
  await field("Mieru 传输").selectOption("TCP");
  await save();
  assert.equal(
    (await current("Mieru UDP")).protocol_settings.mieru.transport,
    "TCP",
  );
  await edit("Mieru UDP");
  await selectType("http");
  await expect(field("Mieru 传输")).toHaveCount(0);
  await save();
  node = await current("Mieru UDP");
  assert.deepEqual(node.protocol_settings.mieru, defaults);
  cleanNativeSettings(node.protocol_settings);
  assert.equal(node.protocol_settings.tls.enabled, false);
  assert.equal(node.host, "mieru.example.test");
  assert.deepEqual(failures, []);
  console.log(
    "✓ Mieru TCP selection persists; switching away removes its traffic pattern while keeping the node address",
  );
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
