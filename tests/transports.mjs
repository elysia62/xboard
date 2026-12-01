import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { A, U, harness } from "./harness.mjs";
import { serveWorker, browserOptions } from "./worker-server.mjs";

const withBrowser = process.argv.includes("--browser");
const h = await harness(4, {}, { assets: withBrowser });
const base = A + "/server/manage";
const list = () => h.api(base + "/getNodes?all=1", 1);
const get = async (id) => (await list()).find((n) => n.id === id);
const input = (name, type, transport) => ({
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
const create = async (name, type, transport) => {
  await h.api(base + "/save", 1, input(name, type, transport));
  return (await list()).find((n) => n.name === name);
};
const update = (node, transport) =>
  h.api(base + "/save", 1, {
    ...node,
    show: !!node.show,
    enabled: !!node.enabled,
    rate_time_enable: !!node.rate_time_enable,
    request_id: randomUUID(),
    protocol_settings: { ...node.protocol_settings, transport },
  });
const nodeConfig = (id, v2 = false, headers = {}) =>
  h.mf.dispatchFetch(
    `https://api.test${v2 ? "/api/v2/server/config" : "/api/v1/server/UniProxy/config"}?node_id=${id}&token=${h.nodeToken}`,
    { headers },
  );
let browser, server;
try {
  await h.grant(2);
  const user = await h.one("SELECT token FROM v2_user WHERE id=2");
  const subscribe = (flag, name, headers = {}) =>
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
    const v1 = await (await nodeConfig(node.id)).json(),
      v2 = await (await nodeConfig(node.id, true)).json();
    assert.deepEqual(v1, v2);
    assert.equal(v1.network, "httpupgrade");
    assert.deepEqual(v1.networkSettings, {
      path: "/upgrade",
      host: "front.example.test",
    });
    for (const flag of ["clash", "sing_box"]) {
      const response = await subscribe(flag, name);
      assert.equal(response.status, 200);
      const config = await response.json();
      if (flag === "clash") {
        assert.equal(config.proxies.length, 1);
        assert.equal(config.proxies[0].network, "ws");
        assert.equal(config.proxies[0]["ws-opts"]["v2ray-http-upgrade"], true);
        assert.equal(config.proxies[0]["ws-opts"].path, "/upgrade");
      } else {
        const outbound = config.outbounds.find((n) => n.type === protocol);
        assert.deepEqual(outbound.transport, {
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
    const config = await (await nodeConfig(node.id)).json();
    assert.equal(config.network, "xhttp");
    assert.equal(config.networkSettings.mode, mode);
    const clash = await (await subscribe("clash", node.name)).json();
    assert.equal(clash.proxies[0].network, "xhttp");
    assert.equal(clash.proxies[0]["xhttp-opts"].mode, mode);
    assert.equal(
      (await subscribe("sing_box", node.name)).status,
      422,
      "XHTTP cannot silently become TCP",
    );
    const uri = new URL(
      Buffer.from(await (await subscribe("base64", node.name)).text(), "base64")
        .toString()
        .trim(),
    );
    assert.equal(uri.searchParams.get("type"), "xhttp");
    assert.equal(uri.searchParams.get("mode"), mode);
    xhttp.push(node);
  }
  for (const flag of ["surge", "quantumult_x", "loon", "stash", "surfboard"])
    assert.equal((await subscribe(flag, xhttp[0].name)).status, 422);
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
      .trim(),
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
  assert.equal((await wsConfig.json()).networkSettings.path, "/ws?ed=2048");
  const clashWS = await (await subscribe("clash", ws.name)).json();
  assert.equal(clashWS.proxies[0]["ws-opts"]["max-early-data"], 2048);
  assert.equal(
    clashWS.proxies[0]["ws-opts"]["early-data-header-name"],
    "Sec-WebSocket-Protocol",
  );
  const singWS = await (await subscribe("sing_box", ws.name)).json();
  assert.equal(
    singWS.outbounds.find((n) => n.type === "vless").transport.max_early_data,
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
    (await (await subscribe("clash", wsQuery.name)).json()).proxies[0][
      "ws-opts"
    ].path,
    "/ws?a=one%26two",
  );
  const wsQueryURI = new URL(
    Buffer.from(
      await (await subscribe("base64", wsQuery.name)).text(),
      "base64",
    )
      .toString()
      .trim(),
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
    (await changed.json()).proxies[0]["ws-opts"]["max-early-data"],
    4096,
  );
  // A row from the old schema stores ed in the path. Reading and editing normalize it.
  await h.run(
    "INSERT INTO v2_server(name,type,host,port,server_port,group_ids,protocol_settings) VALUES('Legacy early data','vless','legacy.example.test',443,8443,'[1]',?)",
    JSON.stringify({
      tls: { enabled: true },
      transport: {
        kind: "ws",
        path: "/legacy?x=1&%65%64=1024",
        host: "front.example.test",
      },
    }),
  );
  const legacy = (await list()).find((n) => n.name === "Legacy early data");
  assert.equal(legacy.protocol_settings.transport.path, "/legacy?x=1");
  assert.equal(legacy.protocol_settings.transport.max_early_data, 1024);
  const publicLegacy = (await h.api(U + "/server/fetch", 2)).find(
    (n) => n.id === legacy.id,
  );
  assert.deepEqual(publicLegacy.transport, legacy.protocol_settings.transport);
  assert.equal(
    (await (await nodeConfig(legacy.id)).json()).networkSettings.path,
    "/legacy?x=1&ed=1024",
  );
  await update(legacy, legacy.protocol_settings.transport);
  assert.equal(
    JSON.parse(
      (
        await h.one(
          "SELECT protocol_settings FROM v2_server WHERE id=?",
          legacy.id,
        )
      ).protocol_settings,
    ).transport.path,
    "/legacy?x=1",
  );
  console.log(
    "✓ WS early-data fields, revision/cache/ETag changes and legacy path normalization preserve semantics and request queries",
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
    const config = await (await nodeConfig(node.id)).json();
    assert.equal(config.network, "xhttp");
    assert.deepEqual(config.networkSettings.extra, transport.extra);
    assert.equal((await subscribe("base64", name)).status, 200);
    assert.equal((await subscribe("clash", name)).status, 422);
  }
  const before = (await h.one("SELECT COUNT(*) AS n FROM v2_server")).n;
  const cases = [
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
      input("Rejected transport", type, transport),
      422,
    );
  assert.equal((await h.one("SELECT COUNT(*) AS n FROM v2_server")).n, before);
  await h.api(
    base + "/save",
    2,
    input("Forbidden", "vless", { kind: "xhttp", path: "/x" }),
    403,
  );
  await h.grant(3, { group_id: 2 });
  assert.deepEqual(await h.api(U + "/server/fetch", 3), []);
  console.log(
    "✓ unsupported combinations, invalid fields, reserved ed queries and injected headers reject before writes; group authorization remains enforced",
  );

  if (withBrowser) {
    const { chromium, expect } = await import("@playwright/test");
    const failures = [];
    server = await serveWorker({
      worker: () => h.mf,
      allowedOrigin: "https://panel.test",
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
    const cookie = (token) => [
      {
        name: "xboard_session",
        value: token,
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ];
    await context.addCookies(cookie(h.tokens[0]));
    const page = await context.newPage();
    page.on("pageerror", (e) => failures.push(e.message));
    await page.goto(server.origin + "/admin/servers");
    await page.getByRole("button", { name: "创建节点", exact: true }).click();
    await page.locator('[name="name"]').fill("Browser transport");
    await page.locator('[name="host"]').fill("browser.example.test");
    await page.getByLabel("传输方式", { exact: true }).selectOption("xhttp");
    await page
      .getByLabel("HTTP 传输路径", { exact: true })
      .fill("/browser-xhttp");
    await page
      .getByLabel("XHTTP 模式", { exact: true })
      .selectOption("packet-up");
    await page.getByRole("button", { name: "保存节点", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    let saved = (await list()).find((n) => n.name === "Browser transport");
    assert.equal(saved.protocol_settings.transport.mode, "packet-up");
    const edit = () =>
      page
        .getByRole("row")
        .filter({ hasText: "Browser transport" })
        .getByRole("button", { name: "编辑", exact: true })
        .click();
    await edit();
    await expect(page.getByLabel("XHTTP 模式", { exact: true })).toHaveValue(
      "packet-up",
    );
    await page
      .getByLabel("传输方式", { exact: true })
      .selectOption("httpupgrade");
    await page
      .getByLabel("HTTP 传输路径", { exact: true })
      .fill("/browser-upgrade");
    await page.getByRole("button", { name: "保存节点", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    saved = (await list()).find((n) => n.id === saved.id);
    assert.equal(saved.protocol_settings.transport.kind, "httpupgrade");
    assert.equal(saved.protocol_settings.transport.mode, "auto");
    await page.setViewportSize({ width: 390, height: 844 });
    await edit();
    await page.getByLabel("传输方式", { exact: true }).selectOption("ws");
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
    await page.getByRole("button", { name: "保存节点", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await context.addCookies(cookie(h.tokens[1]));
    await page.goto(server.origin + "/subscription");
    await page
      .getByLabel("包含线路", { exact: true })
      .fill("Browser transport");
    await page
      .getByLabel("客户端格式", { exact: true })
      .selectOption("sing_box");
    await page.getByRole("button", { name: "生成预览", exact: true }).click();
    await expect(page.locator("pre.preview")).toContainText(
      '"max_early_data": 2048',
    );
    const preview = JSON.parse(await page.locator("pre.preview").textContent());
    const fromWorker = await (
      await subscribe("sing_box", "Browser transport")
    ).json();
    assert.deepEqual(preview, fromWorker);
    assert.deepEqual(failures, []);
    console.log(
      "✓ unified Worker production-CSP browser creates/edits new transports, resets incompatible fields, and matches user WebWorker preview at 390px",
    );
  }
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
