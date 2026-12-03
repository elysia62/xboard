import type { SubscriptionNode } from "../packages/contracts/src/index.ts";
import { required } from "./test-types.ts";
import type { AdminNode } from "./protocol-fixtures.ts";
import {
  openQuickSubscription,
  deliveredSubscription,
} from "./browser-subscription.ts";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { A, U, harness } from "./harness.ts";
import { serveWorker, browserOptions } from "./worker-server.ts";

const h = await harness(3, {}, { assets: true });
const manage = A + "/server/manage";
const name = "Browser encrypted node";
const all = () => h.api<AdminNode[]>(manage + "/getNodes?all=1", 1);
const current = async () =>
  required((await all()).find((node) => node.name === name));
const failures: string[] = [];
let browser: import("@playwright/test").Browser | undefined;
let server!: Awaited<ReturnType<typeof serveWorker>>;
let releaseGeneration = () => {};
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
  let failGeneration = true;
  const blockedGeneration = new Promise<void>((resolve) => {
    releaseGeneration = resolve;
  });
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== server.origin) {
      failures.push("Unexpected browser request: " + url.origin);
      return route.abort();
    }
    if (
      failGeneration &&
      request.method() === "POST" &&
      url.pathname === manage + "/generateKey" &&
      request.postDataJSON().kind === "ech"
    ) {
      failGeneration = false;
      await blockedGeneration;
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "fixture_busy", message: "临时生成失败，请重试" },
        }),
      });
    }
    return route.continue();
  });
  await context.addInitScript(() => {
    window.__advancedTlsMessages = [];
    window.__advancedTlsCsp = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__advancedTlsCsp.push(event.violatedDirective);
    });
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      postMessage(
        message: unknown,
        transfer: Transferable[] | StructuredSerializeOptions = [],
      ) {
        window.__advancedTlsMessages.push(structuredClone(message));
        return Array.isArray(transfer)
          ? super.postMessage(message, transfer)
          : super.postMessage(message, transfer);
      }
    };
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
  const inspectDraft = async () => {
    await button("高级 JSON").click();
    const value = JSON.parse(await field("协议配置（JSON）").inputValue());
    await button("取消 JSON 编辑").click();
    return value;
  };
  const noPrivateWorkerFields = async (decryption = "") => {
    const messages = await page.evaluate(() => window.__advancedTlsMessages);
    assert.ok(messages.length, "A real browser Worker must receive a preview");
    const serialized = JSON.stringify(messages);
    assert.ok(!serialized.includes("ech_private_key"));
    assert.ok(!serialized.includes("ech_key_path"));
    assert.ok(!serialized.includes("BEGIN ECH KEYS"));
    assert.ok(!serialized.includes("decryption"));
    if (decryption) assert.ok(!serialized.includes(decryption));
    assert.deepEqual(await page.evaluate(() => window.__advancedTlsCsp), []);
  };

  await page.goto(server.origin + "/admin/servers");
  await button("添加节点").click();
  await page.getByLabel("协议类型", { exact: true }).selectOption("vless");
  await page.locator('[name="name"]').fill(name);
  await page.locator('[name="host"]').fill("browser.example.test");
  await field("安全性").selectOption("tls");
  await field("服务器名称指示(SNI)").fill("tls.example.test");
  await field("启用 ECH").check();
  await expect(field("允许不安全连接")).toBeDisabled();
  await expect(field("允许不安全连接")).not.toBeChecked();
  await field("ECH 公共域名").fill("public.example.test");
  await button("自动生成 ECH 密钥对").click();
  await expect(button("提交")).toBeDisabled();
  await expect(page.locator('[name="type"]')).toBeDisabled();
  await expect(field("父级节点")).toBeDisabled();
  await expect(field("服务器名称指示(SNI)")).toBeDisabled();
  releaseGeneration();
  await expect(page.getByRole("alert")).toContainText("临时生成失败");
  await expect(button("自动生成 ECH 密钥对")).toBeEnabled();
  await expect(field("ECH 配置 (PEM)")).toHaveValue("");
  assert.equal((await all()).length, 0, "Failed generation cannot save a node");
  await button("自动生成 ECH 密钥对").click();
  await expect(field("ECH 配置 (PEM)")).toHaveValue(/BEGIN ECH CONFIGS/);
  await expect(field("ECH Key")).toHaveCount(0);
  await field("VLESS Encryption").check();
  const publicConfig = field("encryption");
  const keyType = (index: number) => field(`第 ${index + 1} 对认证密钥类型`);
  await expect(field("生成密钥对数")).toHaveValue("1");
  await expect(keyType(0)).toHaveValue("x25519");
  await keyType(0).selectOption("mlkem768");
  await button("生成 VLESS 加密配置").click();
  await expect(publicConfig).toHaveValue(
    /^mlkem768x25519plus\.native\.0rtt\.[A-Za-z0-9_-]{1579}$/,
  );
  await field("生成密钥对数").selectOption("8");
  const keyTypes = [
    "mlkem768",
    "x25519",
    "mlkem768",
    "mlkem768",
    "x25519",
    "x25519",
    "mlkem768",
    "x25519",
  ];
  for (const [index, type] of keyTypes.entries())
    await keyType(index).selectOption(type);
  const single = await publicConfig.inputValue();
  await button("生成 VLESS 加密配置").click();
  await expect(publicConfig).not.toHaveValue(single);
  await expect(field("decryption")).toHaveCount(0);
  const keys = (await publicConfig.inputValue()).split(".");
  assert.deepEqual(
    keys.slice(3).map((key) => Buffer.from(key, "base64url").length),
    keyTypes.map((type) => (type === "mlkem768" ? 1184 : 32)),
  );
  await expect(publicConfig).toHaveAttribute("maxlength", "16384");
  await publicConfig.fill(
    [...keys.slice(0, 3), "100-60-80", ...keys.slice(3)].join("."),
  );
  await button("编辑 VLESS 服务端解密配置").click();
  const privateConfig = field("decryption");
  const serverKeys = (await privateConfig.inputValue()).split(".");
  assert.deepEqual(
    serverKeys.slice(3).map((key) => Buffer.from(key, "base64url").length),
    keyTypes.map((type) => (type === "mlkem768" ? 64 : 32)),
  );
  await privateConfig.fill(
    [
      ...serverKeys.slice(0, 3),
      "100-100-120",
      "100-1-2",
      ...serverKeys.slice(3),
    ].join("."),
  );
  await button("收起 VLESS 服务端解密配置").click();
  assert.equal(
    (await all()).length,
    0,
    "Generated keys remain a draft until save",
  );
  const draft = await inspectDraft();
  assert.match(draft.ech_private_key, /BEGIN ECH KEYS/);
  assert.match(
    draft.encryption.decryption,
    /^mlkem768x25519plus\.native\.600s\./,
  );
  await save();
  let node = await current();
  assert.equal(node.protocol_settings.tls.ech.enabled, true);
  assert.equal(node.protocol_settings.encryption.enabled, true);
  const publicNodes = await h.api<SubscriptionNode[]>(U + "/server/fetch", 2);
  assert.equal(
    required(publicNodes[0]).encryption,
    draft.encryption.encryption,
  );
  assert.ok(!JSON.stringify(publicNodes).includes("decryption"));
  assert.ok(!JSON.stringify(publicNodes).includes("BEGIN ECH KEYS"));
  console.log(
    "✓ ECH and VLESS generation failures are retryable; private keys stay hidden by default and generated settings save only after explicit node save",
  );

  await button("配置预览").click();
  await field("预览格式").selectOption("clash");
  await button("生成预览").click();
  await expect(page.locator("pre.preview")).toContainText('"ech-opts"');
  await expect(page.locator("pre.preview")).toContainText(
    draft.encryption.encryption,
  );
  await noPrivateWorkerFields(draft.encryption.decryption);
  await field("预览格式").selectOption("sing_box");
  await button("生成预览").click();
  await expect(page.getByRole("dialog")).toContainText("0 条可用节点");
  await button("关闭").click();
  await authenticate(h.tokens[1]!);
  const link = await openQuickSubscription(page, server.origin);
  const active = await deliveredSubscription(page, link, {
    flag: "clash",
    filter: name,
  });
  const publicOutput = await active.text();
  assert.ok(publicOutput.includes('"ech-opts"'));
  assert.ok(!publicOutput.includes(draft.encryption.decryption));
  assert.ok(!publicOutput.includes("ech_private_key"));
  await deliveredSubscription(
    page,
    link,
    { flag: "sing_box", filter: name },
    422,
  );
  console.log(
    "✓ admin WASM and subscriber output preserve public encryption settings and filter unsupported formats",
  );

  await authenticate(h.tokens[0]!);
  await page.goto(server.origin + "/admin/servers");
  await page.setViewportSize({ width: 390, height: 844 });
  await edit();
  await expect(field("ECH 配置 (PEM)")).not.toHaveValue("");
  await expect(field("生成密钥对数")).toHaveValue("8");
  for (const [index, type] of keyTypes.entries())
    await expect(keyType(index)).toHaveValue(type);
  await expect(field("encryption")).toHaveValue(draft.encryption.encryption);
  await field("ECH 配置 (PEM)").scrollIntoViewIfNeeded();
  await mkdir("build/advanced-tls-browser", { recursive: true });
  await page.screenshot({
    path: "build/advanced-tls-browser/ech-mobile.png",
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

  await field("安全性").selectOption("none");
  await expect(field("启用 ECH")).not.toBeChecked();
  let changed = await inspectDraft();
  assert.deepEqual(changed.tls.ech, {
    enabled: false,
    config: "",
    query_server_name: "",
  });
  assert.equal(changed.ech_private_key, "");
  assert.equal(
    changed.encryption.enabled,
    true,
    "VLESS encryption is independent of TLS",
  );
  await field("启用 ECH").check();
  await expect(field("安全性")).toHaveValue("tls");
  await field("ECH 查询域名").fill("dns.example.test");
  await field("VLESS Encryption").uncheck();
  changed = await inspectDraft();
  assert.deepEqual(changed.encryption, {
    enabled: false,
    encryption: "",
    decryption: "",
  });
  await save();
  node = await current();
  assert.equal(
    node.protocol_settings.tls.ech.query_server_name,
    "dns.example.test",
  );
  assert.equal(node.protocol_settings.ech_private_key, "");
  await edit();
  await page.locator('[name="type"]').selectOption("tuic");
  await expect(field("启用 ECH")).toBeChecked();
  await expect(field("VLESS Encryption")).toHaveCount(0);
  await save();
  node = await current();
  assert.equal(node.type, "tuic");
  assert.equal(node.protocol_settings.tls.ech.enabled, true);
  assert.equal(node.protocol_settings.ech_private_key, "");
  assert.equal(node.protocol_settings.encryption.enabled, false);

  await edit();
  await page.locator('[name="type"]').selectOption("vless");
  await field("安全性").selectOption("reality");
  await button("生成 Reality 密钥对").click();
  await expect(field("公钥(Public key)")).not.toHaveValue("");
  await field("启用 ECH").check();
  await expect(field("安全性")).toHaveValue("tls");
  changed = await inspectDraft();
  assert.equal(changed.reality_private_key, "");
  assert.equal(changed.tls.reality_public_key, "");
  await field("安全性").selectOption("reality");
  await expect(field("启用 ECH")).not.toBeChecked();
  changed = await inspectDraft();
  assert.equal(changed.ech_private_key, "");
  assert.equal(changed.tls.ech.config, "");
  await button("关闭").click();
  assert.deepEqual(await page.evaluate(() => window.__advancedTlsCsp), []);
  assert.deepEqual(failures, []);
  console.log(
    "✓ 390px editing, DNS ECH, TLS disable, protocol changes and Reality switches clear incompatible settings and private material",
  );
  console.log(
    "Advanced TLS browser regression passed against the unified Worker and production CSP.",
  );
} finally {
  releaseGeneration();
  await browser?.close();
  await server?.close();
  await h.dispose();
}

declare global {
  interface Window {
    __advancedTlsCsp: string[];
    __advancedTlsMessages: unknown[];
  }
}
