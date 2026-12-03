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

let browser: import("@playwright/test").Browser | undefined;
let server!: Awaited<ReturnType<typeof serveWorker>>;
const failures: string[] = [];
try {
  await h.grant(2);
  server = await serveWorker({
    worker: () => h.mf,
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
  const auth = (uid: number) =>
    context.addCookies([
      {
        name: "xboard_session",
        value: h.tokens[uid - 1]!,
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
  await auth(1);
  const page = await context.newPage();
  page.on("pageerror", (e) => failures.push(e.message));
  const field = (label: string) => page.getByLabel(label, { exact: true }),
    button = (label: string) =>
      page.getByRole("button", { name: label, exact: true }),
    check = (label: string) =>
      page.getByRole("checkbox", { name: label, exact: true });
  const list = () => h.api<AdminNode[]>(A + "/server/manage/getNodes?all=1", 1);
  const get = async (name: string) =>
    required((await list()).find((n) => n.name === name));
  const save = async () => {
    await button("提交").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  const edit = async (name: string) => {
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
  await field("安全性").selectOption("tls");
  await field("传输协议").selectOption("xhttp");
  await field("服务器名称指示(SNI)").fill("reality.example.test");
  await field("XHTTP 模式").selectOption("packet-up");
  await save();
  let n = await get("XHTTP browser");
  assert.equal(n.protocol_settings.transport.kind, "xhttp");
  await edit(n.name);
  await page.locator('[name="type"]').selectOption("trojan");
  await expect(field("传输协议")).toHaveValue("xhttp");
  await expect(check("VLESS Encryption")).toHaveCount(0);
  await field("安全性").selectOption("reality");
  await expect(field("传输协议")).toHaveValue("xhttp");
  await button("生成 Reality 密钥对").click();
  await expect(field("公钥(Public key)")).not.toHaveValue("");
  await expect(field("传输协议")).toHaveValue("xhttp");
  await field("端口(port)").fill("9443");
  await save();
  n = await get(n.name);
  assert.equal(n.type, "trojan");
  assert.equal(n.protocol_settings.reality_server_port, 9443);
  assert.equal(n.protocol_settings.transport.kind, "xhttp");
  assert.ok(n.protocol_settings.reality_private_key);
  await edit(n.name);
  await expect(field("端口(port)")).toHaveValue("9443");
  await expect(field("安全性")).toHaveValue("reality");
  await page.setViewportSize({ width: 390, height: 844 });
  await field("端口(port)").scrollIntoViewIfNeeded();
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
  assert.ok(required(text).includes("type=xhttp"));
  assert.ok(required(text).includes("security=reality"));
  assert.ok(!required(text).includes(n.protocol_settings.reality_private_key));
  assert.ok(!required(text).includes("9443"));
  await field("预览格式").selectOption("clash");
  await button("生成预览").click();
  await expect(page.getByRole("dialog")).toContainText("0 条可用节点");
  await button("关闭").click();
  await auth(2);
  const link = await openQuickSubscription(page, server.origin);
  const output = await deliveredSubscription(page, link, {
    flag: "base64",
    filter: n.name,
  });
  const subscriberUri = Buffer.from(await output.text(), "base64")
    .toString()
    .trim();
  assert.equal(new URL(subscriberUri).searchParams.get("security"), "reality");
  assert.equal(new URL(subscriberUri).searchParams.get("type"), "xhttp");
  assert.ok(!subscriberUri.includes(n.protocol_settings.reality_private_key));
  await deliveredSubscription(
    page,
    link,
    { flag: "clash", filter: n.name },
    422,
  );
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
    JSON.parse(required(await page.locator("pre.preview").textContent()))
      .proxies[0].network,
    "xhttp",
  );
  await button("关闭").click();
  await edit(n.name);
  await page.locator('[name="type"]').selectOption("vmess");
  await expect(field("传输协议")).toHaveValue("xhttp");
  await expect(field("公钥(Public key)")).toHaveCount(0);
  await save();
  n = await get(n.name);
  assert.equal(n.protocol_settings.reality_private_key, "");
  assert.equal(n.protocol_settings.reality_server_port, 443);
  assert.equal(n.protocol_settings.tls.reality_public_key, "");
  assert.equal(n.protocol_settings.transport.kind, "xhttp");
  assert.deepEqual(await page.evaluate(() => window.__csp), []);
  assert.deepEqual(failures, []);
  console.log(
    "✓ VMess/Trojan XHTTP form, Reality key generation preserves transport, target-port reload, VLESS switch and VMess key cleanup, admin WASM preview/subscription delivery consistency, capability filtering and 390px layout",
  );
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}

declare global {
  interface Window {
    __csp: string[];
  }
}
