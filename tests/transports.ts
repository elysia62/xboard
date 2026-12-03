import { readJson } from "./protocol-fixtures.ts";
import type {
  ClashDocument,
  SingDocument,
  ClientDocument,
  NodeConfiguration,
} from "./protocol-fixtures.ts";
import type { SubscriptionNode } from "../packages/contracts/src/index.ts";
import { required } from "./test-types.ts";
import type {
  AdminNode,
  RawSettings,
  UserCredential,
} from "./protocol-fixtures.ts";
import {
  openQuickSubscription,
  deliveredSubscription,
} from "./browser-subscription.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { A, U, harness, nodeEditInput } from "./harness.ts";
import { serveWorker, browserOptions } from "./worker-server.ts";

const withBrowser = process.argv.includes("--browser");
const h = await harness(4, {}, { assets: withBrowser });
const base = A + "/server/manage";
const list = () => h.api<AdminNode[]>(base + "/getNodes?all=1", 1);
const get = async (id: number) =>
  required((await list()).find((n) => n.id === id));
const input = (name: string, type: string, transport: RawSettings) => ({
  name,
  type,
  host: "node.example.test",
  port: 443,
  server_port: 8443,
  group_ids: [1],
  protocol_settings: {
    tls: { enabled: true, server_name: "tls.example.test" },
    transport,
  },
});
const create = async (name: string, type: string, transport: RawSettings) => {
  await h.api(base + "/save", 1, input(name, type, transport));
  return required((await list()).find((n) => n.name === name));
};
const update = (node: AdminNode, transport: RawSettings) =>
  h.api(base + "/save", 1, {
    ...nodeEditInput(node),
    request_id: randomUUID(),
    protocol_settings: { ...node.protocol_settings, transport },
  });
const nodeConfig = (id: number, v2 = false, headers = {}) =>
  h.mf.dispatchFetch(
    `https://api.test${v2 ? "/api/v2/server/config" : "/api/v1/server/UniProxy/config"}?node_id=${id}&token=${h.nodeToken}`,
    { headers },
  );
let browser: import("@playwright/test").Browser | undefined;
let server!: Awaited<ReturnType<typeof serveWorker>>;
try {
  await h.grant(2);
  const user = required(
    await h.one<UserCredential>("SELECT token FROM v2_user WHERE id=2"),
  );
  const subscribe = (flag: string, name: string, headers = {}) =>
    h.mf.dispatchFetch(
      `https://api.test/api/v1/client/subscribe?token=${user.token}&flag=${flag}&filter=${encodeURIComponent(name)}`,
      { headers },
    );
  const upstream = [];
  for (const protocol of ["vmess", "vless", "trojan"]) {
    const name = "Upgrade " + protocol;
    const node = await create(name, protocol, {
      kind: "httpupgrade",
      path: "/upgrade",
      host: "front.example.test",
    });
    const v1 = await readJson<NodeConfiguration>(await nodeConfig(node.id)),
      v2 = await readJson<NodeConfiguration>(await nodeConfig(node.id, true));
    assert.deepEqual(v1, v2);
    assert.equal(v1.network, "httpupgrade");
    assert.deepEqual(v1.networkSettings, {
      path: "/upgrade",
      host: "front.example.test",
    });
    for (const flag of ["clash", "sing_box"]) {
      const response = await subscribe(flag, name);
      assert.equal(response.status, 200);
      const config = await readJson<ClientDocument>(response);
      if (flag === "clash") {
        const lines = required(config.proxies).filter(
          (proxy) => proxy.name === `${name} (${node.id})`,
        );
        assert.equal(lines.length, 1);
        assert.equal(required(lines[0]).network, "ws");
        assert.equal(
          required(required(lines[0])["ws-opts"])["v2ray-http-upgrade"],
          true,
        );
        assert.equal(required(required(lines[0])["ws-opts"]).path, "/upgrade");
      } else {
        const outbound = required(config.outbounds).find(
          (n) => n.tag === `${name} (${node.id})`,
        );
        assert.deepEqual(required(outbound).transport, {
          type: "httpupgrade",
          path: "/upgrade",
          host: "front.example.test",
        });
      }
    }
    upstream.push(node);
  }
  const xhttp = [];
  for (const mode of ["auto", "packet-up", "stream-up", "stream-one"]) {
    const node = await create("XHTTP " + mode, "vless", {
      kind: "xhttp",
      path: "/transfer",
      host: "front.example.test",
      mode,
    });
    const config = await readJson<NodeConfiguration>(await nodeConfig(node.id));
    assert.equal(config.network, "xhttp");
    assert.equal(config.networkSettings.mode, mode);
    const clash = await readJson<ClashDocument>(
      await subscribe("clash", node.name),
    );
    assert.equal(required(clash.proxies[0]).network, "xhttp");
    assert.equal(required(required(clash.proxies[0])["xhttp-opts"]).mode, mode);
    assert.equal(
      (await subscribe("sing_box", node.name)).status,
      422,
      "XHTTP cannot silently become TCP",
    );
    const uri = new URL(
      Buffer.from(await (await subscribe("base64", node.name)).text(), "base64")
        .toString()
        .trim()
        .split("\n")
        .at(-1),
    );
    assert.equal(uri.searchParams.get("type"), "xhttp");
    assert.equal(uri.searchParams.get("mode"), mode);
    xhttp.push(node);
  }
  for (const flag of ["surge", "quantumult_x", "loon", "stash", "surfboard"])
    assert.equal((await subscribe(flag, required(xhttp[0]).name)).status, 422);
  const queryNode = await create("XHTTP query preservation", "vless", {
    kind: "xhttp",
    path: "/transfer?token=value%20with%20space",
    mode: "packet-up",
  });
  assert.equal(
    (await subscribe("clash", queryNode.name)).status,
    422,
    "Mihomo treats ? as part of URL.Path, unlike Xray; do not generate a mismatching profile",
  );
  const queryURI = new URL(
    Buffer.from(
      await (await subscribe("base64", queryNode.name)).text(),
      "base64",
    )
      .toString()
      .trim()
      .split("\n")
      .at(-1),
  );
  assert.equal(
    queryURI.searchParams.get("path"),
    "/transfer?token=value%20with%20space",
  );
  console.log(
    "✓ HTTPUpgrade VMess/VLESS/Trojan and four XHTTP modes persist through V1/V2 and supported subscriptions; unsupported formats do not downgrade",
  );

  let ws = await create("Early data WS", "vless", {
    kind: "ws",
    path: "/ws",
    host: "front.example.test",
    max_early_data: 2048,
    early_data_header_name: "Sec-WebSocket-Protocol",
  });
  const wsConfig = await nodeConfig(ws.id),
    oldConfigEtag = wsConfig.headers.get("etag");
  assert.equal(
    (await readJson<NodeConfiguration>(wsConfig)).networkSettings.path,
    "/ws?ed=2048",
  );
  const clashWS = await readJson<ClashDocument>(
    await subscribe("clash", ws.name),
  );
  assert.equal(
    required(required(clashWS.proxies[0])["ws-opts"])["max-early-data"],
    2048,
  );
  assert.equal(
    required(required(clashWS.proxies[0])["ws-opts"])["early-data-header-name"],
    "Sec-WebSocket-Protocol",
  );
  const singWS = await readJson<SingDocument>(
    await subscribe("sing_box", ws.name),
  );
  assert.equal(
    required(
      required(singWS.outbounds.find((n) => n.type === "vless")).transport,
    ).max_early_data,
    2048,
  );
  const wsQuery = await create("WS query preservation", "vless", {
    kind: "ws",
    path: "/ws?a=one%26two",
    max_early_data: 1024,
    early_data_header_name: "Sec-WebSocket-Protocol",
  });
  assert.equal((await subscribe("sing_box", wsQuery.name)).status, 422);
  assert.equal(
    required(
      (await readJson<ClashDocument>(await subscribe("clash", wsQuery.name)))
        .proxies[0],
    )["ws-opts"]!.path,
    "/ws?a=one%26two",
  );
  const wsQueryURI = new URL(
    Buffer.from(
      await (await subscribe("base64", wsQuery.name)).text(),
      "base64",
    )
      .toString()
      .trim()
      .split("\n")
      .at(-1),
  );
  assert.equal(wsQueryURI.searchParams.get("path"), "/ws?a=one%26two&ed=1024");
  const oldSubscription = await subscribe("clash", ws.name),
    oldEtag = oldSubscription.headers.get("etag");
  await oldSubscription.text();
  await update(ws, { ...ws.protocol_settings.transport, max_early_data: 4096 });
  ws = await get(ws.id);
  assert.equal(
    (await nodeConfig(ws.id, false, { "if-none-match": oldConfigEtag })).status,
    200,
  );
  const changed = await subscribe("clash", ws.name, {
    "if-none-match": oldEtag,
  });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get("etag"), oldEtag);
  assert.equal(
    required(
      required((await readJson<ClashDocument>(changed)).proxies[0])["ws-opts"],
    )["max-early-data"],
    4096,
  );
  console.log(
    "✓ explicit WS early-data fields, revision/cache/ETag changes preserve semantics and request queries",
  );

  for (const type of ["vmess", "trojan"]) {
    const name = "Latest XHTTP " + type;
    const transport = {
      kind: "xhttp",
      path: "/latest",
      mode: "packet-up",
      extra: { headers: { "X-Test": "latest" } },
    };
    const node = await create(name, type, transport);
    const stored = await get(node.id);
    assert.equal(stored.type, type);
    assert.equal(stored.protocol_settings.transport.kind, "xhttp");
    assert.equal(stored.protocol_settings.transport.mode, "packet-up");
    assert.deepEqual(stored.protocol_settings.transport.extra, transport.extra);
    const config = await readJson<NodeConfiguration>(await nodeConfig(node.id));
    assert.equal(config.network, "xhttp");
    assert.deepEqual(config.networkSettings.extra, transport.extra);
    assert.equal((await subscribe("base64", name)).status, 200);
    assert.equal((await subscribe("clash", name)).status, 422);
  }
  const before = required(
    await h.one<{ n: number }>("SELECT COUNT(*) AS n FROM v2_server"),
  ).n;
  const cases: [string, RawSettings][] = [
    ["shadowsocks", { kind: "xhttp", path: "/x" }],
    ["shadowsocks", { kind: "httpupgrade", path: "/x" }],
    [
      "vless",
      {
        kind: "httpupgrade",
        path: "/x",
        max_early_data: 1,
        early_data_header_name: "Sec-WebSocket-Protocol",
      },
    ],
    [
      "vless",
      {
        kind: "ws",
        path: "/x",
        max_early_data: 4097,
        early_data_header_name: "Sec-WebSocket-Protocol",
      },
    ],
    [
      "vless",
      {
        kind: "ws",
        path: "/x",
        max_early_data: 1,
        early_data_header_name: "Host",
      },
    ],
    ["vless", { kind: "ws", path: "/x?first=?&%65%64=1024" }],
    ["vless", { kind: "xhttp", path: "https://other.test/x" }],
    ["vless", { kind: "httpupgrade", path: "/x#fragment" }],
    ["vless", { kind: "httpupgrade", path: "/x?query=ambiguous" }],
    ["vless", { kind: "httpupgrade", path: "/x%2Fy" }],
    ["vless", { kind: "httpupgrade", path: "/x%61" }],
    ["vless", { kind: "ws", path: "/x", host: "x\r\nInjected: true" }],
    ["vless", { kind: "ws", path: "/x", mode: "stream-up" }],
    ["vless", { kind: "xhttp", path: "/x", service_name: "grpc" }],
    ["vless", { kind: "xhttp", path: "/x", extra: { arbitrary: true } }],
  ];
  for (const [type, transport] of cases)
    await h.api(
      base + "/save",
      1,
      input("Rejected transport", required(type), transport),
      422,
    );
  assert.equal(
    required(await h.one<{ n: number }>("SELECT COUNT(*) AS n FROM v2_server"))
      .n,
    before,
  );
  await h.api(
    base + "/save",
    2,
    input("Forbidden", "vless", { kind: "xhttp", path: "/x" }),
    403,
  );
  await h.grant(3, { group_id: 2 });
  assert.deepEqual(await h.api<SubscriptionNode[]>(U + "/server/fetch", 3), []);
  console.log(
    "✓ unsupported combinations, invalid fields, reserved ed queries and injected headers reject before writes; group authorization remains enforced",
  );

  if (withBrowser) {
    const { chromium, expect } = await import("@playwright/test");
    const failures: string[] = [];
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
        : route.abort(),
    );
    const cookie = (token: string) => [
      {
        name: "xboard_session",
        value: token,
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict" as const,
      },
    ];
    await context.addCookies(cookie(h.tokens[0]!));
    const page = await context.newPage();
    page.on("pageerror", (e) => failures.push(e.message));
    await page.goto(server.origin + "/admin/servers");
    await page.getByRole("button", { name: "添加节点", exact: true }).click();
    await page.getByLabel("协议类型", { exact: true }).selectOption("vless");
    await page.locator('[name="name"]').fill("Browser transport");
    await page.locator('[name="host"]').fill("browser.example.test");
    await page.getByLabel("传输协议", { exact: true }).selectOption("xhttp");
    await page
      .getByLabel("HTTP 传输路径", { exact: true })
      .fill("/browser-xhttp");
    await page
      .getByLabel("XHTTP 模式", { exact: true })
      .selectOption("packet-up");
    await page.getByRole("button", { name: "提交", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    let saved = required(
      (await list()).find((n) => n.name === "Browser transport"),
    );
    assert.equal(saved.protocol_settings.transport.mode, "packet-up");
    const edit = async () => {
      const row = page
        .getByRole("row")
        .filter({ hasText: "Browser transport" });
      const trigger = row.getByRole("button", {
        name: "操作 Browser transport",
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
    await edit();
    await expect(page.getByLabel("XHTTP 模式", { exact: true })).toHaveValue(
      "packet-up",
    );
    await page
      .getByLabel("传输协议", { exact: true })
      .selectOption("httpupgrade");
    await page
      .getByLabel("HTTP 传输路径", { exact: true })
      .fill("/browser-upgrade");
    await page.getByRole("button", { name: "提交", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    saved = required((await list()).find((n) => n.id === saved.id));
    assert.equal(saved.protocol_settings.transport.kind, "httpupgrade");
    assert.equal(saved.protocol_settings.transport.mode, "auto");
    await page.setViewportSize({ width: 390, height: 844 });
    await edit();
    await page.getByLabel("传输协议", { exact: true }).selectOption("ws");
    await page.getByLabel("Early Data 字节数", { exact: true }).fill("2048");
    await page
      .getByLabel("WebSocket 路径", { exact: true })
      .fill("/browser-ws");
    await mkdir("build/transport-browser", { recursive: true });
    await page
      .getByLabel("Early Data 字节数", { exact: true })
      .scrollIntoViewIfNeeded();
    await page.screenshot({
      path: "build/transport-browser/editor-mobile.png",
      fullPage: true,
      animations: "disabled",
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await page.getByRole("button", { name: "提交", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await context.addCookies(cookie(h.tokens[1]!));
    const link = await openQuickSubscription(page, server.origin);
    const output = await deliveredSubscription(page, link, {
      flag: "sing_box",
      filter: "Browser transport",
    });
    const profile = await readJson<ClientDocument>(output);
    assert.ok(
      required(profile.outbounds).some(
        (outbound) => outbound.transport?.max_early_data === 2048,
      ),
    );
    assert.deepEqual(
      profile,
      await readJson<SingDocument>(
        await subscribe("sing_box", "Browser transport"),
      ),
    );
    assert.deepEqual(failures, []);
    console.log(
      "✓ unified Worker production-CSP browser creates/edits new transports, resets incompatible fields, and delivers the subscriber profile at 390px",
    );
  }
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
