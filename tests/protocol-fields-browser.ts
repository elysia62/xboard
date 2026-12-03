import type { SubscriptionNode } from "../packages/contracts/src/index.ts";
import { required } from "./test-types.ts";
import type { AdminNode, UserCredential } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { A, U, harness } from "./harness.ts";
import { serveWorker, browserOptions } from "./worker-server.ts";

const h = await harness(3, {}, { assets: true });
const manage = A + "/server/manage";
const name = "Protocol field browser";
const all = () => h.api<AdminNode[]>(manage + "/getNodes?all=1", 1);
const current = async () =>
  required((await all()).find((node) => node.name === name));
let browser: import("@playwright/test").Browser | undefined;
let server!: Awaited<ReturnType<typeof serveWorker>>;
const failures: string[] = [];
try {
  await h.grant(2);
  const subscriber = await h.one<UserCredential>(
    "SELECT token FROM v2_user WHERE id=2",
  );
  const subscription = async () => {
    const response = await h.mf.dispatchFetch(
      `https://api.test/api/v1/client/subscribe?token=${required(subscriber).token}&flag=sing_box&filter=${encodeURIComponent(name)}`,
    );
    assert.equal(response.status, 200);
    return response.json() as Promise<
      import("./protocol-fixtures.ts").SingDocument
    >;
  };
  server = await serveWorker({
    worker: () => h.mf,
    onError: (error) => failures.push(String(error)),
  });
  browser = await chromium.launch(browserOptions);
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.on("pageerror", (error) => failures.push(error.message));
  await page
    .context()
    .route("**/*", (route) =>
      new URL(route.request().url()).origin === server.origin
        ? route.continue()
        : route.abort(),
    );
  await page.context().addCookies([
    {
      name: "xboard_session",
      value: h.tokens[0]!,
      url: server.origin,
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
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
  await page.goto(server.origin + "/admin/servers");
  await button("添加节点").click();
  await mkdir("build/ui-alignment", { recursive: true });
  const metrics = await page.getByRole("dialog").evaluate((dialog) => {
    const title = dialog.querySelector("h2")!;
    const input = dialog.querySelector<HTMLInputElement>('[name="name"]')!;
    const body = dialog.querySelector(".server-editor-body")!;
    const rateSwitch = dialog.querySelector(
      '.server-dynamic-rate [role="switch"]',
    )!;
    const submit = dialog.querySelector('[type="submit"]')!;
    const tags = dialog.querySelector('[name="tags"]')!;
    return {
      width: dialog.getBoundingClientRect().width,
      height: dialog.getBoundingClientRect().height,
      titleSize: getComputedStyle(title).fontSize,
      titleLineHeight: getComputedStyle(title).lineHeight,
      inputHeight: input.getBoundingClientRect().height,
      inputSize: getComputedStyle(input).fontSize,
      bodyPadding: getComputedStyle(body).padding,
      rateSwitchHeight: rateSwitch.getBoundingClientRect().height,
      submitWidth: submit.getBoundingClientRect().width,
      tagInputSize: getComputedStyle(tags).fontSize,
    };
  });
  assert.equal(metrics.width, 576);
  assert.equal(metrics.height, 912);
  assert.equal(metrics.titleSize, "18px");
  assert.equal(metrics.titleLineHeight, "28px");
  assert.equal(metrics.inputHeight, 36);
  assert.equal(metrics.inputSize, "12px");
  assert.equal(metrics.bodyPadding, "24px");
  assert.ok(Math.abs(metrics.rateSwitchHeight - 18) < 0.1);
  assert.equal(metrics.submitWidth, 88);
  assert.equal(metrics.tagInputSize, "12px");
  await writeFile(
    "build/ui-alignment/admin-node-dialog-metrics.json",
    JSON.stringify(metrics, null, 2) + "\n",
  );
  await page.screenshot({
    path: "build/ui-alignment/admin-node-dialog-1440.png",
    animations: "disabled",
  });
  await page.locator('[name="name"]').fill(name);
  await page.locator('[name="host"]').fill("node.example.test");
  const tags = field("节点标签");
  await tags.fill("香港");
  await tags.press("Enter");
  await expect(button("删除标签 香港")).toBeVisible();
  await expect(page.getByRole("dialog")).toBeVisible();
  await tags.fill("香港,高速");
  await tags.press("Enter");
  await expect(button("删除标签 香港")).toHaveCount(1);
  await button("删除标签 香港").click();
  await tags.fill("待删除");
  await tags.press("Enter");
  await tags.press("Backspace");
  await expect(button("删除标签 待删除")).toHaveCount(0);
  // An unfinished tag is committed when focus leaves the field.
  await tags.fill("专线");
  const groups = page.getByRole("combobox", { name: "权限组", exact: true });
  await groups.fill("不存在");
  await expect(page.getByText("未找到结果", { exact: true })).toBeVisible();
  await groups.fill("Custom");
  await groups.press("Enter");
  await expect(button("移除权限组 Custom")).toBeVisible();
  await groups.press("Escape");
  await expect(page.getByRole("listbox", { name: "权限组" })).toHaveCount(0);
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.screenshot({
    path: "build/ui-alignment/admin-node-collections-1440.png",
    animations: "disabled",
  });
  await field("连接端口").fill("8443");
  await button("同步到服务端口").click();
  await expect(field("服务端口")).toHaveValue("8443");
  await field("流量限制 (GB)").fill("2.5");
  await field("协议类型").selectOption("vless");
  await field("安全性").selectOption("tls");
  await field("服务器名称指示(SNI)").fill("tls.example.test");
  await field("客户端指纹").selectOption("ios");
  await field("传输协议").selectOption("h2");
  await expect(field("安全性")).toHaveValue("tls");
  await expect(field("安全性").locator('option[value="none"]')).toBeDisabled();
  await field("HTTP 传输路径").fill("/h2-browser");
  await field("HTTP/2 Host 列表").fill("one.example.test\ntwo.example.test");
  await save();
  let node = await current();
  assert.equal(node.port, 8443);
  assert.equal(node.server_port, 8443);
  assert.equal(node.transfer_enable, 2.5 * 1024 ** 3);
  assert.deepEqual(node.tags, ["高速", "专线"]);
  assert.deepEqual(node.group_ids, [1, 2]);
  assert.equal(node.protocol_settings.node.kernel_type, "singbox");
  assert.deepEqual(node.protocol_settings.tls.alpn, ["h2"]);
  let outbound = (await subscription()).outbounds.find(
    (item) => item.type === "vless",
  );
  assert.deepEqual(required(outbound).transport, {
    type: "http",
    path: "/h2-browser",
    host: ["one.example.test", "two.example.test"],
  });
  assert.equal(
    required(required(required(outbound).tls).utls).fingerprint,
    "ios",
  );
  await edit();
  await expect(button("删除标签 高速")).toBeVisible();
  await expect(button("删除标签 专线")).toBeVisible();
  await expect(button("移除权限组 Custom")).toBeVisible();
  await button("移除权限组 Custom").click();
  await expect(field("流量限制 (GB)")).toHaveValue("2.5");
  await expect(field("HTTP/2 Host 列表")).toHaveValue(
    "one.example.test\ntwo.example.test",
  );
  await field("传输协议").selectOption("tcp");
  await page.locator('[name="type"]').selectOption("tuic");
  await field("心跳间隔（秒）").fill("23");
  await field("0-RTT 握手").check();
  await save();
  node = await current();
  assert.deepEqual(node.group_ids, [1]);
  assert.deepEqual(node.protocol_settings.transport.hosts, []);
  outbound = (await subscription()).outbounds.find(
    (item) => item.type === "tuic",
  );
  assert.equal(required(outbound).heartbeat, "23s");
  assert.equal(required(outbound).zero_rtt_handshake, true);
  await edit();
  await expect(field("心跳间隔（秒）")).toHaveValue("23");
  await expect(field("0-RTT 握手")).toBeChecked();
  await page.locator('[name="type"]').selectOption("anytls");
  await field("客户端指纹").selectOption("qq");
  await field("空闲会话检查间隔（秒）").fill("17");
  await field("空闲会话超时（秒）").fill("41");
  await field("最少保留空闲会话").fill("3");
  await field("填充方案").fill("stop=2\n0=30-30\n1=100-400");
  await page.setViewportSize({ width: 390, height: 844 });
  await field("空闲会话检查间隔（秒）").scrollIntoViewIfNeeded();
  await mkdir("build/protocol-fields-browser", { recursive: true });
  await page.screenshot({
    path: "build/protocol-fields-browser/anytls-mobile.png",
    animations: "disabled",
  });
  await page.screenshot({
    path: "build/ui-alignment/admin-node-dialog-anytls-390.png",
    animations: "disabled",
  });
  const footer = await button("提交").boundingBox();
  assert.ok(footer && footer.y >= 0 && footer.y + footer.height <= 844);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  await save();
  node = await current();
  assert.equal(node.protocol_settings.tuic.heartbeat, "10s");
  assert.equal(node.protocol_settings.tuic.zero_rtt_handshake, false);
  assert.deepEqual(node.protocol_settings.anytls.padding_scheme, [
    "stop=2",
    "0=30-30",
    "1=100-400",
  ]);
  outbound = (await subscription()).outbounds.find(
    (item) => item.type === "anytls",
  );
  assert.equal(required(outbound).idle_session_check_interval, "17s");
  assert.equal(required(outbound).idle_session_timeout, "41s");
  assert.equal(required(outbound).min_idle_session, 3);
  assert.equal(
    required(required(required(outbound).tls).utls).fingerprint,
    "qq",
  );
  await edit();
  await expect(field("客户端指纹")).toHaveValue("qq");
  await expect(field("空闲会话检查间隔（秒）")).toHaveValue("17");
  await expect(field("空闲会话超时（秒）")).toHaveValue("41");
  await expect(field("最少保留空闲会话")).toHaveValue("3");
  await expect(field("启用 ECH")).toBeDisabled();
  await page.locator('[name="type"]').selectOption("vless");
  await expect(
    field("安全性").locator('option[value="reality"]'),
  ).toBeDisabled();
  await field("客户端指纹").selectOption("chrome");
  await field("启用 ECH").check();
  await expect(
    field("客户端指纹").locator('option[value="qq"]'),
  ).toBeDisabled();
  await button("自动生成 ECH 密钥对").click();
  await expect(field("ECH 配置 (PEM)")).toHaveValue(/BEGIN ECH CONFIGS/);
  await button("编辑 ECH 服务端密钥").click();
  const inlineKey = await field("ECH Key").inputValue();
  assert.match(inlineKey, /BEGIN ECH KEYS/);
  await field("ECH Key 路径").fill("/etc/xboard/browser-ech.pem");
  await expect(field("ECH Key")).toHaveValue("");
  await field("ECH Key").fill(inlineKey);
  await expect(field("ECH Key 路径")).toHaveValue("");
  await field("ECH Key 路径").fill("/etc/xboard/browser-ech.pem");
  await save();
  node = await current();
  assert.equal(node.protocol_settings.anytls.idle_session_timeout, "30s");
  assert.equal(node.protocol_settings.ech_private_key, "");
  const configResponse = await h.mf.dispatchFetch(
    `https://api.test/api/v1/server/UniProxy/config?node_id=${node.id}&token=${h.nodeToken}`,
  );
  assert.equal(configResponse.status, 200);
  const config =
    (await configResponse.json()) as import("./protocol-fixtures.ts").NodeConfiguration;
  assert.equal(
    required(config.tls_settings.ech).key_path,
    "/etc/xboard/browser-ech.pem",
  );
  const publicNodes = JSON.stringify(
    await h.api<SubscriptionNode[]>(U + "/server/fetch", 2),
  );
  assert.ok(!publicNodes.includes("ech_key_path"));
  assert.ok(!publicNodes.includes("browser-ech.pem"));
  assert.ok(!JSON.stringify(await subscription()).includes("browser-ech.pem"));
  await edit();
  await button("编辑 ECH 服务端密钥").click();
  await expect(field("ECH Key 路径")).toHaveValue(
    "/etc/xboard/browser-ech.pem",
  );
  await button("自动生成 ECH 密钥对").click();
  await expect(field("ECH Key 路径")).toHaveValue("");
  await expect(field("ECH Key")).toHaveValue(/BEGIN ECH KEYS/);
  await field("ECH Key 路径").fill("/etc/xboard/browser-ech.pem");
  await field("安全性").selectOption("none");
  await save();
  assert.equal((await current()).protocol_settings.ech_key_path, "");

  await button("添加节点").click();
  await page.locator('[name="name"]').fill("AES192 browser");
  await page.locator('[name="host"]').fill("ss.example.test");
  await page.locator('[name="type"]').selectOption("shadowsocks");
  await field("v2ray-plugin (WebSocket)").check();
  await field("加密算法").selectOption("aes-192-gcm");
  await expect(field("v2ray-plugin (WebSocket)")).not.toBeChecked();
  await expect(field("v2ray-plugin (WebSocket)")).toBeDisabled();
  await save();
  const aes = required(
    (await all()).find((item) => item.name === "AES192 browser"),
  );
  assert.equal(aes.protocol_settings.cipher, "aes-192-gcm");
  assert.equal(aes.protocol_settings.node.kernel_type, "singbox");
  assert.equal(aes.protocol_settings.sip003.enabled, false);
  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  await mobileContext.route("**/*", (route) =>
    new URL(route.request().url()).origin === server.origin
      ? route.continue()
      : route.abort(),
  );
  await mobileContext.addCookies(await page.context().cookies());
  const mobilePage = await mobileContext.newPage();
  mobilePage.on("pageerror", (error) => failures.push(error.message));
  await mobilePage.goto(server.origin + "/admin/servers");
  await mobilePage
    .getByRole("button", { name: "添加节点", exact: true })
    .click();
  const mobileDialog = await mobilePage.getByRole("dialog").boundingBox();
  assert.equal(mobileDialog?.width, 390);
  assert.ok(mobileDialog && mobileDialog.height <= 844 * 0.95 + 1);
  await mobilePage.screenshot({
    path: "build/ui-alignment/admin-node-dialog-390.png",
    animations: "disabled",
  });
  await mobilePage.getByText("高级设置", { exact: true }).click();
  const mobileTags = mobilePage.getByLabel("节点标签", { exact: true });
  await mobileTags.fill("手机标签");
  await mobileTags.press("Enter");
  await expect(
    mobilePage.getByRole("button", { name: "删除标签 手机标签", exact: true }),
  ).toBeVisible();
  const mobileGroups = mobilePage.getByRole("combobox", {
    name: "权限组",
    exact: true,
  });
  await mobileGroups.fill("Custom");
  await mobilePage
    .getByRole("listbox", { name: "权限组", exact: true })
    .getByRole("option", { name: "Custom", exact: true })
    .click();
  await expect(
    mobilePage.getByRole("button", { name: "移除权限组 Custom", exact: true }),
  ).toBeVisible();
  await mobileGroups.press("Escape");
  await mobilePage.screenshot({
    path: "build/ui-alignment/admin-node-collections-390.png",
    animations: "disabled",
  });
  const mobileFooter = await mobilePage
    .getByRole("button", { name: "提交", exact: true })
    .boundingBox();
  assert.ok(
    mobileFooter &&
      mobileFooter.y >= 0 &&
      mobileFooter.y + mobileFooter.height <= 844,
  );
  assert.equal(
    await mobilePage.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  await mobilePage.getByRole("button", { name: "取消", exact: true }).click();
  await expect(mobilePage.getByRole("dialog")).toHaveCount(0);
  await mobileContext.close();
  assert.deepEqual(failures, []);
  console.log(
    "✓ Desktop/mobile node tags and searchable groups persist; browser saves/reopens H2, iOS, TUIC, AnyTLS and ECH fields, clears incompatible protocol values and keeps private paths out of subscriptions",
  );
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
