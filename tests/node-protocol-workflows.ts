import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, expect, type Page } from "@playwright/test";
import type { AdminNode } from "../packages/api-client/src/index.ts";
import { A, harness } from "./harness.ts";
import { browserOptions, serveWorker } from "./worker-server.ts";

const types = [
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
] as const;
type Protocol = (typeof types)[number];
const h = await harness(1, {}, { assets: true });
const getNodes = () =>
  h.api<AdminNode[]>(A + "/server/manage/getNodes?all=1", 1) as Promise<
    AdminNode[]
  >;
async function readNode(name: string) {
  const node = (await getNodes()).find((value) => value.name === name);
  assert.ok(node, name);
  return node;
}
const errors: string[] = [];
const server = await serveWorker({
  worker: () => h.mf,
  onError: (e) => errors.push(String(e)),
});
let browser;
try {
  browser = await chromium.launch(browserOptions);
  await mkdir("build/ui-alignment", { recursive: true });
  for (const width of [1440, 390]) {
    const context = await browser.newContext({
      viewport: { width, height: width === 1440 ? 1000 : 844 },
      ...(width === 390 ? { isMobile: true, hasTouch: true } : {}),
    });
    try {
      await context.addCookies([
        {
          name: "xboard_session",
          value: h.tokens[0]!,
          url: server.origin,
          httpOnly: true,
          sameSite: "Strict",
        },
      ]);
      const page = await context.newPage();
      await page.route("**/*", (route) =>
        new URL(route.request().url()).origin === server.origin
          ? route.continue()
          : route.abort(),
      );
      page.on("pageerror", (err) => errors.push(err.message));
      await page.goto(server.origin + "/admin/servers");
      await testForms(page, width);
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(errors, []);
  console.log(
    "✓ Ten protocols at 1440px and 390px: create, reopen, edit, protected copy, change protocol and save through the production Worker",
  );
} finally {
  await browser?.close();
  await server.close();
  await h.dispose();
}

async function testForms(page: Page, width: number) {
  const dialog = page.getByRole("dialog");
  const field = (name: string) => dialog.getByLabel(name, { exact: true });
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  const action = async (name: string, command: string) => {
    const row = page
      .getByRole("row")
      .filter({ has: page.getByText(name, { exact: true }) });
    await row
      .getByRole("button", { name: "操作 " + name, exact: true })
      .click();
    await page
      .locator(".admin-row-actions:popover-open")
      .getByRole("button", { name: command, exact: true })
      .click();
  };
  const save = async () => {
    await button("提交").click();
    await expect(dialog).toHaveCount(0);
  };
  for (const [index, type] of types.entries()) {
    const name = type + " workflow " + width;
    const host = type + ".example.test";
    await page.getByRole("button", { name: "添加节点", exact: true }).click();
    await field("协议类型").selectOption(type);
    await field("节点名称").fill(name);
    await field("节点地址").fill(host);
    await field("自定义节点ID((选填))").fill("case-" + width + "-" + type);
    if (type !== "shadowsocks") {
      const plain = ["vmess", "vless", "socks", "http"].includes(type);
      await expect(field("安全性")).toHaveValue(plain ? "none" : "tls");
      await expect(field("服务器名称指示(SNI)")).toHaveCount(plain ? 0 : 1);
    }
    if (type === "tuic") {
      await expect(field("拥塞控制")).toHaveValue("bbr");
      await expect(field("h3")).toBeChecked();
    }
    if (type === "vmess" || type === "vless" || type === "trojan")
      await expect(field("传输协议")).toHaveValue("tcp");
    await save();
    const original = await readNode(name);
    assert.equal(original.type, type);
    await action(name, "编辑");
    await field("连接端口").fill("8443");
    switch (type) {
      case "vmess":
        await field("传输协议").selectOption("grpc");
        await field("gRPC 服务名称").fill("rpc-test");
        break;
      case "vless":
        await field("传输协议").selectOption("h2");
        await expect(field("安全性")).toHaveValue("tls");
        await field("传输协议").selectOption("xhttp");
        await expect(field("多路复用 (Multiplex)")).toBeDisabled();
        await field("HTTP 传输路径").fill("/xdata");
        break;
      case "trojan":
        await field("安全性").selectOption("reality");
        await field("伪装站点(dest)").fill("cover.example.test");
        await button("生成 Reality 密钥对").click();
        await expect(field("私钥(Private key)")).not.toHaveValue("");
        break;
      case "shadowsocks":
        await field("加密算法").selectOption("2022-blake3-aes-256-gcm");
        await button("生成 SS2022 服务端密钥").click();
        await expect(field("SS2022 服务端密钥")).toHaveAttribute(
          "type",
          "password",
        );
        await expect(field("SS2022 服务端密钥")).not.toHaveValue("");
        break;
      case "hysteria2":
        await field("端口跳跃").fill("8443,22000-22100");
        await field("跳跃间隔（秒）").fill("45");
        await field("启用 Salamander 混淆").check();
        await field("混淆密码").fill("temporary-test-only");
        await expect(field("上行带宽（Mbps）")).toHaveValue("");
        await expect(field("下行带宽（Mbps）")).toHaveValue("");
        await field("上行带宽（Mbps）").fill("100");
        await field("下行带宽（Mbps）").fill("200");
        await field("下行带宽（Mbps）").fill("");
        break;
      case "tuic":
        await field("拥塞控制").selectOption("cubic");
        await field("UDP中继模式").selectOption("quic");
        await field("心跳间隔（秒）").fill("22");
        break;
      case "anytls":
        await expect(field("填充方案")).toHaveValue("");
        await button("使用默认方案").click();
        await expect(field("填充方案")).toHaveValue(/2=400-500,c,500-1000/);
        await field("最少保留空闲会话").fill("3");
        await field("客户端指纹").selectOption("ios");
        await button("高级 JSON").click();
        const jsonField = field("协议配置（JSON）");
        const validJson = await jsonField.inputValue();
        await jsonField.fill('{"value": "sensitive-test-marker", invalid}');
        await button("应用 JSON 到表单").click();
        await expect(dialog.getByRole("alert")).toHaveText(
          "JSON 格式错误，请检查引号、逗号和括号。",
        );
        await jsonField.fill(validJson);
        await button("应用 JSON 到表单").click();
        await expect(field("客户端指纹")).toHaveValue("ios");
        await field("填充方案").scrollIntoViewIfNeeded();
        assert.ok(
          await dialog.evaluate(
            (element) => element.scrollWidth <= element.clientWidth,
          ),
        );
        await page.screenshot({
          path: `build/ui-alignment/anytls-default-padding-${width}.png`,
          animations: "disabled",
        });
        break;
      case "naive":
        await expect(field("允许不安全连接")).toBeDisabled();
        await field("服务器名称指示(SNI)").fill("naive-cert.example.test");
        break;
      case "socks":
      case "http":
        await field("安全性").selectOption("tls");
        await field("服务器名称指示(SNI)").fill(type + "-cert.example.test");
        break;
    }
    if (["hysteria2", "tuic", "http"].includes(type)) {
      await field("服务器名称指示(SNI)").fill(type + "-cert.example.test");
      await field("启用 ECH").check();
      await button("自动生成 ECH 密钥对").click();
      await expect(field("ECH 配置 (PEM)")).toHaveValue(/BEGIN ECH CONFIGS/);
      await expect(field("ECH Key")).toHaveCount(0);
    }
    await save();
    const edited = await readNode(name);
    assert.equal(edited.port, 8443);
    assert.equal(edited.revision, original.revision + 1);
    switch (type) {
      case "vmess":
        assert.equal(
          edited.protocol_settings.transport.service_name,
          "rpc-test",
        );
        break;
      case "vless":
        assert.equal(edited.protocol_settings.node.kernel_type, "xray");
        assert.equal(edited.protocol_settings.transport.path, "/xdata");
        break;
      case "trojan":
        assert.ok(edited.protocol_settings.tls.reality_public_key);
        break;
      case "shadowsocks":
        assert.ok(edited.protocol_settings.ss2022.server_key);
        break;
      case "hysteria2":
        assert.equal(edited.protocol_settings.hysteria2.hop_interval, 45);
        assert.equal(edited.protocol_settings.hysteria2.up_mbps, 100);
        assert.equal(edited.protocol_settings.hysteria2.down_mbps, 0);
        break;
      case "tuic":
        assert.equal(edited.protocol_settings.tuic.heartbeat, "22s");
        break;
      case "anytls":
        assert.equal(edited.protocol_settings.anytls.padding_scheme.length, 9);
        break;
      default:
        assert.equal(
          edited.protocol_settings.tls.server_name,
          type + "-cert.example.test",
        );
        break;
    }
    await action(name, "复制");
    const copyName = name + " copy";
    await field("新节点名称").fill(copyName);
    await button("确认复制").click();
    await expect(dialog).toHaveCount(0);
    const copied = await readNode(copyName);
    assert.equal(copied.type, type);
    assert.equal(copied.host, edited.host);
    assert.equal(copied.code, null);
    assert.equal(copied.show, 0);
    assert.equal(copied.enabled, 0);
    assert.equal(copied.port, 8443);
    if (type === "trojan")
      assert.ok(
        copied.protocol_settings.reality_private_key !==
          edited.protocol_settings.reality_private_key,
      );
    else if (type === "shadowsocks")
      assert.ok(
        copied.protocol_settings.ss2022.server_key !==
          edited.protocol_settings.ss2022.server_key,
      );
    else if (type === "hysteria2")
      assert.ok(
        copied.protocol_settings.hysteria2.obfs.password !==
          edited.protocol_settings.hysteria2.obfs.password,
      );
    else
      assert.ok(
        JSON.stringify(copied.protocol_settings) ===
          JSON.stringify(edited.protocol_settings),
      );
    await action(copyName, "编辑");
    const next: Protocol = types[(index + 1) % types.length]!;
    await field("协议类型").selectOption(next);
    await expect(field("节点名称")).toHaveValue(copyName);
    await expect(field("节点地址")).toHaveValue(host);
    await save();
    const switched = await readNode(copyName);
    assert.equal(switched.type, next);
    assert.equal(switched.id, copied.id);
    if (next !== "shadowsocks")
      assert.ok(!switched.protocol_settings.ss2022.server_key);
    if (next !== "hysteria2")
      assert.ok(!switched.protocol_settings.hysteria2.obfs.password);
    if (next !== "anytls")
      assert.deepEqual(switched.protocol_settings.anytls.padding_scheme, []);
    if (!["vless", "trojan"].includes(next))
      assert.ok(!switched.protocol_settings.reality_private_key);
  }
  await action("vmess workflow " + width, "编辑");
  await dialog.getByText("高级设置", { exact: true }).click();
  await button("编辑节点高级配置").click();
  await button("填入 Xray 出站示例").click();
  await button("应用节点配置").click();
  await expect(
    field("协议类型").locator('option[value="socks"]'),
  ).toBeDisabled();
  await expect(
    field("协议类型").locator('option[value="http"]'),
  ).toBeDisabled();
  await expect(field("传输协议").locator('option[value="h2"]')).toBeDisabled();
  await button("取消").click();
  await action("vless workflow " + width, "编辑");
  await field("协议类型").selectOption("hysteria2");
  await expect(field("h2")).toBeDisabled();
  await expect(field("h3")).toBeChecked();
  await expect(field("启用 ECH")).toBeDisabled();
  await expect(field("启用 Salamander 混淆")).toBeDisabled();
  await button("取消").click();
  await action("vless workflow " + width, "编辑");
  await field("协议类型").selectOption("socks");
  await expect(field("安全性")).toHaveValue("none");
  await expect(field("安全性").locator('option[value="tls"]')).toBeDisabled();
  await button("取消").click();
  await page.getByRole("button", { name: "配置预览", exact: true }).click();
  await field("预览格式").selectOption("sing_box");
  await button("生成预览").click();
  const output = dialog.locator("pre.preview");
  await expect(output).toContainText('"naive"');
  const profile = JSON.parse(await output.innerText());
  const proxy = profile.outbounds.find(
    (entry: { type: string; tag: string }) =>
      entry.type === "naive" && entry.tag.includes("naive workflow " + width),
  );
  assert.ok(proxy);
  assert.equal(proxy.username, "1");
  assert.equal(proxy.password, "00000000-0000-4000-8000-000000000000");
  await button("关闭").click();
  // The native URI has no separate SNI setting. Set the certificate name equal to the connection address.
  await action("naive workflow " + width, "编辑");
  await field("服务器名称指示(SNI)").fill("naive.example.test");
  await save();
  await page.getByRole("button", { name: "配置预览", exact: true }).click();
  await field("预览格式").selectOption("base64");
  await button("生成预览").click();
  await expect(output).toBeVisible();
  const naiveLink = (await output.innerText())
    .split("\n")
    .find(
      (line) =>
        line.startsWith("naive+https://") &&
        new URL(line).hostname === "naive.example.test",
    );
  assert.ok(naiveLink, "Naive URI after setting matching SNI");
  const uri = new URL(naiveLink);
  assert.equal(decodeURIComponent(uri.username), "1");
  assert.equal(
    decodeURIComponent(uri.password),
    "00000000-0000-4000-8000-000000000000",
  );
  assert.equal(uri.port, "8443");
  await button("关闭").click();
}
