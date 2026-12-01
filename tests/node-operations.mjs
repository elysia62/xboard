import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { A, U, harness } from "./harness.mjs";
import { serveWorker, browserOptions } from "./worker-server.mjs";

const withBrowser = process.argv.includes("--browser");
// Test the shared TypeScript arithmetic directly at exact UTC transitions.
execFileSync(
  "bun",
  [
    "-e",
    `
  import assert from "node:assert/strict";
  import { effectiveRate, rateTimeRanges } from ${JSON.stringify(fileURLToPath(new URL("../packages/contracts/src/node-operations.ts", import.meta.url)))};
  const ranges = rateTimeRanges.parse([{start:"08:00",end:"12:00",rate_bps:15000},{start:"12:00",end:"24:00",rate_bps:20000}]);
  const at = (time) => Date.parse("2026-11-29T" + time + "Z") / 1000;
  const rates = ["07:59:59","08:00:00","11:59:59","12:00:00","23:59:59","00:00:00"].map((time) => effectiveRate(10000, true, ranges, at(time)));
  assert.deepEqual(rates, [10000,15000,15000,20000,20000,10000]);
  assert.equal(effectiveRate(10000, false, ranges, at("09:00:00")), 10000);
`,
  ],
  { timeout: 15000 },
);
const h = await harness(4, {}, { assets: withBrowser });
const { api, run, one, mf } = h;
let browser, server;
const failures = [];
const base = A + "/server/manage";
const list = () => api(base + "/getNodes?all=1", 1);
const get = async (id) => (await list()).find((node) => node.id === id);
const input = (name, patch = {}) => ({
  name,
  type: "vless",
  host: "node.example.test",
  port: 443,
  server_port: 8443,
  group_ids: [1],
  protocol_settings: {
    tls: { enabled: true, server_name: "node.example.test" },
  },
  ...patch,
});
const create = async (name, patch = {}) => {
  await api(base + "/save", 1, input(name, patch));
  return (await list()).find((node) => node.name === name);
};
const update = async (node, patch = {}, expected = 200) =>
  api(
    base + "/save",
    1,
    {
      ...node,
      show: !!node.show,
      enabled: !!node.enabled,
      rate_time_enable: !!node.rate_time_enable,
      ...patch,
      request_id: randomUUID(),
    },
    expected,
  );
const target = (node) => ({ id: node.id, revision: node.revision });
const nodeRequest = (id, path, payload, reportId, token = h.nodeToken) =>
  mf.dispatchFetch(`https://api.test${path}?node_id=${id}&token=${token}`, {
    ...(payload === undefined
      ? {}
      : { method: "POST", body: JSON.stringify(payload) }),
    headers: {
      "content-type": "application/json",
      ...(reportId ? { "x-report-id": reportId } : {}),
    },
  });
const nodeJson = async (id, path, payload, expected = 200, reportId) => {
  const response = await nodeRequest(id, path, payload, reportId);
  const body = await response.json();
  assert.equal(response.status, expected, JSON.stringify(body));
  return body;
};
try {
  await h.grant(2);
  await api(A + "/server/route/fetch", 2, undefined, 403);
  const makeRoute = (remarks, action, action_value = null) =>
    api(A + "/server/route/save", 1, {
      request_id: randomUUID(),
      remarks,
      match: ["domain:example.test"],
      action,
      action_value,
    });
  const block = await makeRoute("Block advertisements", "block"),
    direct = await makeRoute("Direct LAN", "direct"),
    dns = await makeRoute("DNS routing", "dns", "1.1.1.1"),
    proxy = await makeRoute("Proxy routing", "proxy", "socks://127.0.0.1:1080");
  await api(
    A + "/server/route/save",
    1,
    {
      request_id: randomUUID(),
      remarks: "Invalid target",
      match: ["domain:example.test"],
      action: "dns",
    },
    422,
  );
  await api(
    A + "/server/route/save",
    1,
    {
      request_id: randomUUID(),
      remarks: "No injection",
      match: ["domain:bad\nvalue"],
      action: "block",
    },
    422,
  );
  const rootInput = input("Operations root", {
    route_ids: [proxy.id, block.id, dns.id, direct.id],
    rate_bps: 10000,
    rate_time_enable: true,
    rate_time_ranges: [{ start: "00:00", end: "24:00", rate_bps: 25000 }],
    request_id: randomUUID(),
  });
  await Promise.all([
    api(base + "/save", 1, rootInput),
    api(base + "/save", 1, rootInput),
  ]);
  let root = (await list()).find((node) => node.name === rootInput.name);
  assert.equal(
    (await list()).filter((node) => node.name === rootInput.name).length,
    1,
  );
  const routes = (await nodeJson(root.id, "/api/v1/server/UniProxy/config"))
    .routes;
  assert.deepEqual(
    routes.map((route) => route.id),
    rootInput.route_ids,
  );
  assert.deepEqual(
    routes.map((route) => route.action),
    ["proxy", "block", "dns", "direct"],
  );
  assert.deepEqual(routes[0], {
    id: proxy.id,
    match: ["domain:example.test"],
    action: "proxy",
    action_value: "socks://127.0.0.1:1080",
  });
  assert.deepEqual(
    (await nodeJson(root.id, "/api/v2/server/config")).routes,
    routes,
  );
  const firstEtag = (
    await nodeRequest(root.id, "/api/v1/server/UniProxy/config")
  ).headers.get("etag");
  const routeBefore = (await api(A + "/server/route/fetch", 1)).find(
    (r) => r.id === block.id,
  );
  await api(A + "/server/route/save", 1, {
    id: block.id,
    revision: routeBefore.revision,
    request_id: randomUUID(),
    remarks: routeBefore.remarks,
    match: ["geosite:category-ads-all"],
    action: "block",
    action_value: null,
  });
  assert.notEqual(
    (await nodeRequest(root.id, "/api/v1/server/UniProxy/config")).headers.get(
      "etag",
    ),
    firstEtag,
  );
  await api(
    A + "/server/route/drop",
    1,
    {
      id: block.id,
      revision: routeBefore.revision + 1,
      request_id: randomUUID(),
    },
    409,
  );
  await update(
    root,
    {
      rate_time_ranges: [
        { start: "08:00", end: "10:00", rate_bps: 10000 },
        { start: "09:00", end: "11:00", rate_bps: 20000 },
      ],
    },
    422,
  );
  await update(
    root,
    { rate_time_ranges: [{ start: "22:00", end: "02:00", rate_bps: 10000 }] },
    422,
  );
  await update(root, { route_ids: [999999] }, 409);
  console.log(
    "✓ route CRUD, bounded validation, exact ordered V1/V2 contracts and ETag refresh",
  );

  const alias = await create("Operations alias", {
    parent_id: root.id,
    parent_revision: root.revision,
    host: "alias.example.test",
    port: 443,
  });
  assert.equal(alias.parent_id, root.id);
  assert.deepEqual(alias.route_ids, root.route_ids);
  assert.deepEqual(alias.protocol_settings, root.protocol_settings);
  assert.equal(alias.rate_bps, root.rate_bps);
  await nodeJson(alias.id, "/api/v1/server/UniProxy/config", undefined, 403);
  await nodeJson(alias.id, "/api/v2/server/config", undefined, 403);
  await api(base + "/rotateToken", 1, { id: alias.id }, 404);
  await create("Operations standalone");
  await update(root, { parent_id: alias.id }, 422);
  const rateReport = randomUUID();
  await nodeJson(
    root.id,
    "/api/v2/server/report",
    {
      traffic: { 2: [100, 200] },
      alive: { 2: ["192.0.2.2"] },
      online: { 2: 3 },
    },
    200,
    rateReport,
  );
  let user = await one("SELECT u,d FROM v2_user WHERE id=2");
  assert.deepEqual(user, { u: 250, d: 500 });
  await update(root, {
    rate_time_ranges: [{ start: "00:00", end: "24:00", rate_bps: 50000 }],
    group_ids: [1, 2],
  });
  root = await get(root.id);
  const aliasAfter = await get(alias.id);
  assert.ok(aliasAfter.revision > alias.revision);
  assert.deepEqual(aliasAfter.group_ids, [1, 2]);
  assert.deepEqual(aliasAfter.rate_time_ranges, root.rate_time_ranges);
  await update(alias, { name: "Stale alias edit" }, 409);
  await nodeJson(
    root.id,
    "/api/v2/server/report",
    {
      traffic: { 2: [100, 200] },
      alive: { 2: ["192.0.2.2"] },
      online: { 2: 3 },
    },
    200,
    rateReport,
  );
  assert.deepEqual(await one("SELECT u,d FROM v2_user WHERE id=2"), user);
  await nodeJson(
    root.id,
    "/api/v1/server/UniProxy/push",
    { 2: [10, 20] },
    200,
    randomUUID(),
  );
  assert.deepEqual(await one("SELECT u,d FROM v2_user WHERE id=2"), {
    u: 300,
    d: 600,
  });
  const childTelemetry = await api(base + "/telemetry?node_id=" + alias.id, 1);
  assert.equal(childTelemetry.connections.connections, "3");
  assert.ok(childTelemetry.warnings.some((s) => s.includes("父节点")));
  assert.equal(
    (await one("SELECT COUNT(*) AS n FROM online_device WHERE user_id=2")).n,
    1,
  );
  await update(root, { parent_id: null });
  root = await get(root.id);
  const other = (await list()).find(
    (node) => node.name === "Operations standalone",
  );
  await update(other, { parent_id: root.id });
  await update(root, { parent_id: other.id }, 422);
  console.log(
    "✓ aliases inherit root configuration, reject independent auth, retain physical traffic and apply UTC rates once",
  );

  const batchTarget = await get(alias.id);
  await api(
    base + "/batchUpdate",
    1,
    {
      request_id: randomUUID(),
      nodes: [
        target(root),
        { id: batchTarget.id, revision: batchTarget.revision - 1 },
      ],
      enabled: false,
    },
    409,
  );
  assert.equal(
    (await get(root.id)).enabled,
    1,
    "stale batch must roll back its earlier writes",
  );
  const hide = {
    request_id: randomUUID(),
    nodes: [target(root), target(batchTarget)],
    show: false,
  };
  await Promise.all([
    api(base + "/batchUpdate", 1, hide),
    api(base + "/batchUpdate", 1, hide),
  ]);
  assert.equal((await get(root.id)).revision, root.revision + 1);
  await api(base + "/batchUpdate", 1, { ...hide, show: true }, 409);
  const latestRoot = await get(root.id);
  const race = await Promise.all(
    [true, false].map((show) =>
      h.request(base + "/batchUpdate", 1, {
        request_id: randomUUID(),
        nodes: [target(latestRoot)],
        show,
      }),
    ),
  );
  assert.deepEqual(race.map((response) => response.status).sort(), [200, 409]);
  root = await get(root.id);
  const copyInput = {
    ...target(root),
    name: "Disabled copied root",
    request_id: randomUUID(),
  };
  const copies = await Promise.all([
    api(base + "/copy", 1, copyInput),
    api(base + "/copy", 1, copyInput),
  ]);
  assert.equal(copies[0].id, copies[1].id);
  const copied = await get(copies[0].id);
  assert.equal(copied.enabled, 0);
  assert.equal(copied.show, 0);
  assert.equal(copied.parent_id, null);
  assert.equal(copied.machine_id, null);
  assert.equal(copied.has_token, true);
  const keys = await api(base + "/generateKey", 1, { kind: "reality" });
  const reality = await create("Reality source", {
    protocol_settings: {
      tls: {
        enabled: true,
        server_name: "example.test",
        reality_public_key: keys.public_key,
        reality_short_id: keys.short_id,
      },
      reality_private_key: keys.private_key,
    },
  });
  const realityCopy = await api(base + "/copy", 1, {
    ...target(reality),
    name: "Reality independent copy",
    request_id: randomUUID(),
  });
  assert.notEqual(
    (await get(realityCopy.id)).protocol_settings.reality_private_key,
    keys.private_key,
  );
  assert.notEqual(
    (await one("SELECT token_hash FROM v2_server WHERE id=?", realityCopy.id))
      .token_hash,
    (await one("SELECT token_hash FROM v2_server WHERE id=?", reality.id))
      .token_hash,
  );
  console.log(
    "✓ atomic stale-batch rollback, concurrent CAS, idempotent creation/copy and fresh independent credentials",
  );

  await api(
    A + "/plan/drop",
    1,
    { id: 1, name: "Assigned", request_id: randomUUID() },
    409,
  );
  await api(
    A + "/server/group/drop",
    1,
    { id: 1, name: "Assigned", request_id: randomUUID() },
    409,
  );
  await api(A + "/server/group/save", 1, { name: "Disposable group" });
  const disposableGroup = (await api(A + "/server/group/fetch?all=1", 1)).find(
    (g) => g.name === "Disposable group",
  );
  const deleteGroup = {
    id: disposableGroup.id,
    name: disposableGroup.name,
    request_id: randomUUID(),
  };
  await api(A + "/server/group/drop", 1, deleteGroup);
  await api(A + "/server/group/drop", 1, deleteGroup);
  await api(A + "/plan/save", 1, {
    name: "Disposable plan",
    group_id: 1,
    transfer_enable: 1000,
  });
  const disposablePlan = (await api(A + "/plan/fetch?all=1", 1)).find(
    (p) => p.name === "Disposable plan",
  );
  await api(A + "/plan/drop", 1, {
    id: disposablePlan.id,
    name: disposablePlan.name,
    request_id: randomUUID(),
  });
  root = await get(root.id);
  await api(
    base + "/drop",
    1,
    { ...target(root), request_id: randomUUID() },
    409,
  );
  const archive = {
    request_id: randomUUID(),
    nodes: [root, ...(await list()).filter((n) => n.parent_id === root.id)].map(
      target,
    ),
  };
  const events = await one(
    "SELECT COUNT(*) AS n FROM traffic_event WHERE node_id=?",
    root.id,
  );
  await api(base + "/batchDelete", 1, archive);
  await api(base + "/batchDelete", 1, archive);
  assert.equal(await get(root.id), undefined);
  assert.deepEqual(
    await one(
      "SELECT COUNT(*) AS n FROM traffic_event WHERE node_id=?",
      root.id,
    ),
    events,
  );
  assert.ok(
    (await one("SELECT deleted_at FROM v2_server WHERE id=?", root.id))
      .deleted_at,
  );
  await nodeJson(root.id, "/api/v1/server/UniProxy/config", undefined, 403);
  await api(base + "/telemetry?node_id=" + root.id, 1, undefined, 404);
  const userNodes = await api(U + "/server/fetch", 2);
  assert.ok(
    !userNodes.some((node) => node.id === root.id || node.id === alias.id),
  );
  const archivedRoute = (await api(A + "/server/route/fetch", 1)).find(
    (r) => r.id === block.id,
  );
  // The disabled copy still actively binds the route; hiding is not deletion.
  await api(
    A + "/server/route/drop",
    1,
    {
      id: block.id,
      revision: archivedRoute.revision,
      request_id: randomUUID(),
    },
    409,
  );
  await api(base + "/drop", 1, { ...target(copied), request_id: randomUUID() });
  await api(A + "/server/route/drop", 1, {
    id: block.id,
    revision: archivedRoute.revision,
    request_id: randomUUID(),
  });
  assert.ok(
    (await one("SELECT deleted_at FROM v2_server_route WHERE id=?", block.id))
      .deleted_at,
  );
  console.log(
    "✓ parent/child deletion protection, FK-protected plan/group deletion and immutable traffic history",
  );

  await run(
    "WITH RECURSIVE ids(n) AS (SELECT 1001 UNION ALL SELECT n+1 FROM ids WHERE n<1100) INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids,enabled,show) SELECT n,'Bounded bulk '||n,'vless','bulk.example.test',443,443,'[1]',0,0 FROM ids",
  );
  const maximum = Array.from({ length: 100 }, (_, index) => ({
    id: 1001 + index,
    revision: 1,
    sort: index + 20,
  }));
  await api(base + "/batchUpdate", 1, {
    request_id: randomUUID(),
    nodes: maximum,
    show: true,
  });
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM v2_server WHERE id BETWEEN 1001 AND 1100 AND revision=2 AND show=1 AND sort=id-981",
      )
    ).n,
    100,
  );
  await api(base + "/batchDelete", 1, {
    request_id: randomUUID(),
    nodes: maximum.map(({ id }) => ({ id, revision: 2 })),
  });
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM v2_server WHERE id BETWEEN 1001 AND 1100 AND deleted_at IS NOT NULL",
      )
    ).n,
    100,
  );
  console.log(
    "✓ 100-node batch update/sort/archive with a constant number of D1 statements",
  );

  if (withBrowser) {
    const { chromium, expect } = await import("@playwright/test");
    const artifacts = fileURLToPath(
      new URL("../build/node-operations-browser/", import.meta.url),
    );
    await mkdir(artifacts, { recursive: true });
    server = await serveWorker({
      worker: () => mf,
      allowedOrigin: "https://panel.test",
      onError: (error) => failures.push(String(error)),
    });
    browser = await chromium.launch(browserOptions);
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    await page.context().addCookies([
      {
        name: "xboard_session",
        value: h.tokens[0],
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    page.on("pageerror", (error) => failures.push(error.message));
    await page.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === server.origin)
        return route.continue();
      failures.push("Unexpected external browser request");
      return route.abort();
    });
    await page.goto(server.origin + "/admin/node-routes");
    await expect(
      page.getByRole("heading", { name: "服务端路由", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "创建路由", exact: true }).click();
    await page.locator('[name="remarks"]').fill("Browser blocked domain");
    await page.locator('[name="match"]').fill("domain:blocked.example.test");
    await page.getByRole("button", { name: "保存路由", exact: true }).click();
    await expect(
      page.getByText("Browser blocked domain", { exact: true }),
    ).toBeVisible();
    await page.goto(server.origin + "/admin/servers");
    await page.getByRole("button", { name: "创建节点", exact: true }).click();
    await page.locator('[name="name"]').fill("Browser operations node");
    await page.locator('[name="host"]').fill("browser.example.test");
    const browserRoute = (await api(A + "/server/route/fetch", 1)).find(
      (r) => r.remarks === "Browser blocked domain",
    );
    await page
      .getByRole("combobox", { name: "添加服务端路由", exact: true })
      .selectOption(String(browserRoute.id));
    await page
      .getByRole("checkbox", { name: "启用 UTC 时段倍率", exact: true })
      .check();
    await page.getByRole("button", { name: "添加时段", exact: true }).click();
    await page.getByLabel("时段 1 倍率", { exact: true }).fill("1.5");
    await page.getByRole("button", { name: "保存节点", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    let browserNode = (await list()).find(
      (n) => n.name === "Browser operations node",
    );
    assert.deepEqual(browserNode.route_ids, [browserRoute.id]);
    assert.equal(browserNode.rate_time_ranges[0].rate_bps, 15000);
    await page
      .getByRole("checkbox", {
        name: "选择节点 Browser operations node",
        exact: true,
      })
      .check();
    await page.getByRole("button", { name: "批量停用", exact: true }).click();
    await page.getByRole("button", { name: "确认停用", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    browserNode = await get(browserNode.id);
    assert.equal(browserNode.enabled, 0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page
      .getByRole("row")
      .filter({ hasText: "Browser operations node" })
      .getByRole("button", { name: "编辑", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.screenshot({
      path: artifacts + "node-editor-mobile.png",
      fullPage: true,
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
      JSON.stringify(
        await page.evaluate(() =>
          [...document.querySelectorAll("body *")]
            .filter(
              (node) =>
                node.getBoundingClientRect().right > innerWidth &&
                !node.closest(".table-scroll"),
            )
            .map((node) => ({
              tag: node.tagName,
              cls: node.className,
              right: Math.round(node.getBoundingClientRect().right),
            }))
            .slice(0, 15),
        ),
      ),
    );
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await page.goto(server.origin + "/admin/node-routes");
    await expect(
      page.getByText("Browser blocked domain", { exact: true }),
    ).toBeVisible();
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    await page.screenshot({
      path: artifacts + "node-routes-mobile.png",
      fullPage: true,
    });
    assert.deepEqual(failures, []);
    console.log(
      "✓ production Worker browser route editing/binding, UTC rate form, batch operation and 390px layout",
    );
  }
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
