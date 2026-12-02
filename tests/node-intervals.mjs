import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { A, harness } from "./harness.mjs";
import { serveWorker, browserOptions } from "./worker-server.mjs";

const withBrowser = process.argv.includes("--browser");
const h = await harness(3, {}, { assets: withBrowser });
let browser, server, socket;
const defaults = { push_interval: 120, pull_interval: 120 };
const config = (id, version = 2, headers = {}) =>
  h.mf.dispatchFetch(
    `https://api.test${version === 2 ? "/api/v2/server/config" : "/api/v1/server/UniProxy/config"}?node_id=${id}&token=${h.nodeToken}`,
    { headers },
  );
const input = { site_name: "Interval test", registration_open: true };
const save = (fields, status = 200) =>
  h.api(A + "/config/save", 1, { ...input, ...fields }, status);
try {
  const initial = await h.api(A + "/config/fetch", 1);
  assert.equal(initial.server_push_interval, 120);
  assert.equal(initial.server_pull_interval, 120);
  const machine = await h.api(A + "/server/machine/save", 1, {
    name: "Interval machine",
  });
  await h.api(A + "/server/manage/save", 1, {
    name: "Interval node",
    type: "vless",
    host: "node.example.test",
    port: 443,
    server_port: 1443,
    group_ids: [1],
    machine_id: machine.id,
  });
  const node = await h.one(
    "SELECT id,revision FROM v2_server WHERE name='Interval node'",
  );
  const first = await config(node.id),
    etag = first.headers.get("etag");
  assert.deepEqual((await first.json()).base_config, defaults);
  const machineNodes = () =>
    h.mf.dispatchFetch(
      `https://api.test/api/v2/server/machine/nodes?machine_id=${machine.id}&token=${machine.token}`,
    );
  assert.deepEqual((await (await machineNodes()).json()).base_config, defaults);
  for (const bad of [
    { server_push_interval: 0 },
    { server_push_interval: 29 },
    { server_push_interval: 121 },
    { server_push_interval: 300 },
    { server_push_interval: "60" },
    { server_push_interval: 60.5 },
    { server_pull_interval: 29 },
    { server_pull_interval: 3601 },
    { server_pull_interval: null },
  ])
    await save(bad, 422);
  const before = await h.one(
    "SELECT value FROM revisions WHERE key='settings'",
  );
  await h.api(
    A + "/config/save",
    2,
    { ...input, server_push_interval: 120 },
    403,
  );
  assert.deepEqual(
    await h.one("SELECT value FROM revisions WHERE key='settings'"),
    before,
  );
  await save({ server_push_interval: 60, server_pull_interval: 60 });
  await save({ site_name: "Explicit interval settings" });
  assert.deepEqual(
    (await (await config(node.id)).json()).base_config,
    {
      push_interval: 60,
      pull_interval: 60,
    },
    "Explicit settings survive older editors even when the default changes",
  );
  await save({ server_push_interval: 120, server_pull_interval: 180 });
  const changed = await config(node.id, 2, { "if-none-match": etag });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get("etag"), etag);
  assert.deepEqual((await changed.json()).base_config, {
    push_interval: 120,
    pull_interval: 180,
  });
  assert.deepEqual((await (await config(node.id, 1)).json()).base_config, {
    push_interval: 120,
    pull_interval: 180,
  });
  assert.deepEqual((await (await machineNodes()).json()).base_config, {
    push_interval: 120,
    pull_interval: 180,
  });
  assert.equal(
    (await h.one("SELECT revision FROM v2_server WHERE id=?", node.id))
      .revision,
    node.revision,
    "Global timing does not rotate per-node credentials or revisions",
  );
  await save({ site_name: "Legacy settings editor" });
  assert.deepEqual(
    (await (await config(node.id)).json()).base_config,
    { push_interval: 120, pull_interval: 180 },
    "Older editors preserve optional interval settings",
  );
  const latest = await config(node.id),
    latestEtag = latest.headers.get("etag");
  await latest.text();
  assert.equal(
    (await config(node.id, 2, { "if-none-match": latestEtag })).status,
    304,
  );
  console.log(
    "✓ Node interval defaults, bounds, authorization, legacy preservation, V1/V2 and machine configuration follow live settings; ETags invalidate without node rewrites",
  );

  const upgrade = await h.mf.dispatchFetch(
    `https://api.test/api/v2/server/ws?node_id=${node.id}&token=${h.nodeToken}`,
    { headers: { Upgrade: "websocket" } },
  );
  assert.equal(upgrade.status, 101);
  socket = upgrade.webSocket;
  const sync = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Missing websocket config")),
      10000,
    );
    socket.addEventListener("message", (event) => {
      const value = JSON.parse(event.data);
      if (value.event === "sync.config") {
        clearTimeout(timer);
        resolve(value.data.config);
      }
    });
  });
  socket.accept();
  assert.deepEqual((await sync).base_config, {
    push_interval: 120,
    pull_interval: 180,
  });
  socket.close();
  socket = undefined;
  console.log(
    "✓ WebSocket initial configuration shares the same current interval policy",
  );

  if (withBrowser) {
    const { chromium, expect } = await import("@playwright/test");
    const failures = [];
    server = await serveWorker({
      worker: () => h.mf,
      allowedOrigin: "https://panel.test",
      onError: (error) => failures.push(String(error)),
    });
    browser = await chromium.launch(browserOptions);
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === server.origin
        ? route.continue()
        : route.abort(),
    );
    await context.addCookies([
      {
        name: "xboard_session",
        value: h.tokens[0],
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    const page = await context.newPage();
    page.on("pageerror", (error) => failures.push(error.message));
    await page.goto(server.origin + "/admin/config/system");
    await page
      .getByRole("combobox", { name: "系统设置分类", exact: true })
      .selectOption({ label: "节点配置" });
    const push = page.getByLabel("节点推送动作轮询间隔", { exact: true });
    const pull = page.getByLabel("节点拉取动作轮询间隔", { exact: true });
    await expect(push).toHaveValue("120");
    await expect(pull).toHaveValue("180");
    await push.fill("300");
    await page.getByRole("button", { name: "保存设置", exact: true }).click();
    assert.equal(await push.evaluate((el) => el.validity.valid), false);
    assert.equal(
      (await h.api(A + "/config/fetch", 1)).server_push_interval,
      120,
    );
    await push.fill("90");
    await pull.fill("120");
    await page.getByRole("button", { name: "保存设置", exact: true }).click();
    await expect(
      page.getByText("系统设置已保存。", { exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole("combobox", { name: "系统设置分类" }),
    ).toHaveValue("/config/system/server");
    await expect(push).toHaveValue("90");
    await expect(pull).toHaveValue("120");
    assert.deepEqual((await (await config(node.id)).json()).base_config, {
      push_interval: 90,
      pull_interval: 120,
    });
    await push.scrollIntoViewIfNeeded();
    await mkdir("build/node-intervals-browser", { recursive: true });
    await page.screenshot({
      path: "build/node-intervals-browser/settings-mobile.png",
      animations: "disabled",
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    assert.deepEqual(failures, []);
    console.log(
      "✓ Settings form bounds, save/reload, current node config and 390px layout work in unified production Worker/assets",
    );
  }
} finally {
  socket?.close();
  await browser?.close();
  await server?.close();
  await h.mf.dispose();
}
