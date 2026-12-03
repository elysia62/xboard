import { required } from "./test-types.ts";
import type {
  NodeTelemetry,
  NodeOnlineConnections,
  TelemetryNodeList,
} from "@xboard/api-client";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { A, harness } from "./harness.ts";
import { serveWorker, browserOptions } from "./worker-server.ts";

const h = await harness(60, {}, { assets: process.argv.includes("--browser") });
const base = A + "/server/manage/telemetry";
const { api, run, one, db, mf } = h;
let browser: import("@playwright/test").Browser | undefined,
  workerServer: Awaited<ReturnType<typeof serveWorker>> | undefined;
const errors: string[] = [],
  external: string[] = [];
const status = {
  cpu: 24.5,
  mem: { total: 8192, used: 2048 },
  swap: { total: 0, used: 0 },
  disk: { total: 100000, used: 50000 },
  kernel_status: true,
};
const metrics = {
  uptime: 90061,
  goroutines: 28,
  active_connections: 7,
  total_connections: 81,
  active_users: 2,
  total_users: 50,
  inbound_speed: 1024,
  outbound_speed: 2048,
  load: [0.12, 0.34, 0.56],
  cpu_per_core: [12.5, 35.5],
  kernel_status: true,
  api: { token: "must-never-be-returned" },
  ws: { credential: "must-never-be-returned" },
};
const report = async (
  payload?: unknown,
  id: string = randomUUID(),
  expected = 200,
) => {
  const response = await mf.dispatchFetch(
    `https://api.test/api/v2/server/report?node_id=1&token=${h.nodeToken}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-report-id": id },
      body: JSON.stringify(payload),
    },
  );
  assert.equal(response.status, expected, await response.text());
};
const storedStatus = (id = 1) =>
  one<{
    last_seen_at: number;
    status_json: string;
    status_updated_at: number | null;
    metrics_json: string | null;
    metrics_updated_at: number | null;
    online_updated_at: number | null;
  }>(
    "SELECT last_seen_at,status_json,status_updated_at,metrics_json,metrics_updated_at,online_updated_at FROM node_status WHERE node_id=?",
    id,
  );
const detail = (id = 1) => api<NodeTelemetry>(base + "?node_id=" + id, 1);
const online = (page = 1, id = 1) =>
  api<NodeOnlineConnections>(base + `/online?node_id=${id}&page=${page}`, 1);
try {
  for (const [name, type, host] of [
    ["Telemetry live", "vless", "node.example.test"],
    ["Telemetry old", "vmess", "old.example.test"],
    ["Literal %_ node", "trojan", "empty.example.test"],
  ] as const)
    await api(A + "/server/manage/save", 1, {
      name,
      type,
      host,
      port: 443,
      server_port: 1443,
      group_ids: [1],
      protocol_settings: { tls: { enabled: true } },
    });
  await run(
    "UPDATE v2_user SET plan_id=1,group_id=1,transfer_enable=1000000,expired_at=unixepoch()+3600 WHERE id>1",
  );
  await api(base + "?node_id=1", 0, undefined, 401);
  await api(base + "?node_id=1", 2, undefined, 403);
  await api(base + "/online?node_id=1", 2, undefined, 403);
  await api<TelemetryNodeList>(base + "/nodes", 2, undefined, 403);
  for (const invalid of ["0", "-1", "1.5", "9999999999", "no-node"] as const)
    await api(base + "?node_id=" + invalid, 1, undefined, 422);
  await api(base + "?node_id=999", 1, undefined, 404);
  await api(base + "/online?node_id=999", 1, undefined, 404);
  await api(base + "/online?node_id=1&page=201", 1, undefined, 422);
  await api<TelemetryNodeList>(base + "/nodes?page=0", 1, undefined, 422);
  const empty = await detail(3);
  assert.equal(empty.node.heartbeat_state, "never");
  assert.equal(empty.status.state, "missing");
  assert.equal(empty.metrics.state, "missing");
  assert.equal(empty.connections.connections, "0");
  assert.equal(
    required(
      (
        await api<TelemetryNodeList>(
          base + "/nodes?search=" + encodeURIComponent("%_"),
          1,
        )
      ).items[0],
    ).id,
    3,
  );

  const firstHeartbeat = await mf.dispatchFetch(
    `https://api.test/api/v2/server/config?node_id=3&token=${h.nodeToken}`,
  );
  assert.equal(firstHeartbeat.status, 200);
  await firstHeartbeat.arrayBuffer();
  assert.equal(required(await storedStatus(3)).status_updated_at, null);
  assert.equal(required(await storedStatus(3)).status_json, "{}");
  assert.equal((await detail(3)).status.state, "missing");

  // A snapshot without a sample timestamp must remain explicitly unknown.
  await run(
    "INSERT INTO node_status(node_id,last_seen_at,status_json,status_updated_at) VALUES(2,unixepoch(),?,NULL)",
    JSON.stringify(status),
  );
  assert.equal((await detail(2)).status.state, "unknown");
  await report(
    {
      status,
      metrics,
      online: { 2: Number.MAX_SAFE_INTEGER, 3: Number.MAX_SAFE_INTEGER },
    },
    "initial-telemetry",
  );
  const initial = await detail();
  assert.equal(initial.node.online, true);
  assert.equal(initial.status.state, "fresh");
  assert.equal(
    required(await storedStatus()).status_updated_at,
    required(await storedStatus()).last_seen_at,
    "The first resource sample and heartbeat share the accepted report time",
  );
  assert.equal(required(required(initial).status.data).cpu, 24.5);
  assert.equal(
    required(required(required(initial).status.data).mem).percent,
    25,
  );
  assert.equal(
    required(required(required(initial).status.data).swap).percent,
    null,
  );
  assert.deepEqual(
    required(required(initial).metrics.data).load,
    [0.12, 0.34, 0.56],
  );
  assert.deepEqual(
    required(required(initial).metrics.data).cpu_per_core,
    [12.5, 35.5],
  );
  assert.equal(initial.connections.users, 2);
  assert.equal(
    initial.connections.connections,
    (BigInt(Number.MAX_SAFE_INTEGER) * 2n).toString(),
  );
  assert.equal(initial.connections.capped, false);
  assert.equal(
    JSON.stringify(initial).includes("must-never-be-returned"),
    false,
  );
  assert.equal("protocol_settings" in initial.node, false);
  assert.equal("token_hash" in initial.node, false);
  const identity = await online();
  assert.deepEqual(Object.keys(required(identity.items[0])).sort(), [
    "connections",
    "email",
    "expires_at",
    "seen_at",
    "user_id",
  ]);

  await run(
    "UPDATE node_status SET status_updated_at=unixepoch()-500 WHERE node_id=1",
  );
  await run(
    "UPDATE node_status SET metrics_updated_at=unixepoch()-500 WHERE node_id=1",
  );
  const oldSample = await storedStatus();
  await report({ traffic: { 2: [1, 2] } });
  const heartbeatOnly = await detail();
  assert.equal(heartbeatOnly.node.online, true);
  assert.equal(heartbeatOnly.status.state, "stale");
  assert.equal(heartbeatOnly.metrics.state, "stale");
  assert.equal(
    required(await storedStatus()).status_json,
    required(oldSample).status_json,
  );
  assert.equal(
    required(await storedStatus()).status_updated_at,
    required(oldSample).status_updated_at,
    "Traffic-only reports cannot refresh resource sample time",
  );
  await report({ status }); // Exactly the same status values are a new sample.
  const repeatedSample = await storedStatus();
  assert.equal((await detail()).status.state, "fresh");
  assert.equal(
    required(repeatedSample).status_json,
    required(oldSample).status_json,
  );
  assert.ok(
    required(required(repeatedSample).status_updated_at) >
      required(required(oldSample).status_updated_at),
  );
  assert.equal(
    required(repeatedSample).status_updated_at,
    required(repeatedSample).last_seen_at,
  );
  assert.equal((await detail()).metrics.state, "stale");
  for (const value of [{}, { status: null }] as const) {
    await report(value);
    assert.equal(
      required(await storedStatus()).status_json,
      required(repeatedSample).status_json,
    );
    assert.equal(
      required(await storedStatus()).status_updated_at,
      required(repeatedSample).status_updated_at,
      "An absent/null resource section only advances heartbeat",
    );
  }
  await run(
    "UPDATE node_status SET status_updated_at=unixepoch()-500,last_seen_at=unixepoch()-400 WHERE node_id=1",
  );
  const beforeReplay = await storedStatus();
  await report(
    {
      status,
      metrics,
      online: { 2: Number.MAX_SAFE_INTEGER, 3: Number.MAX_SAFE_INTEGER },
    },
    "initial-telemetry",
  );
  assert.equal(
    (await detail()).node.online,
    false,
    "report replay cannot refresh heartbeat or status",
  );
  assert.equal((await online()).items.length, 0);
  assert.deepEqual(await storedStatus(), beforeReplay);
  const configResponse = await mf.dispatchFetch(
    `https://api.test/api/v2/server/config?node_id=1&token=${h.nodeToken}`,
  );
  assert.equal(configResponse.status, 200);
  await configResponse.arrayBuffer();
  assert.equal((await detail()).node.online, true);
  assert.equal(
    (await detail()).status.state,
    "stale",
    "config pull updates heartbeat only",
  );
  assert.equal(
    required(await storedStatus()).status_updated_at,
    required(beforeReplay).status_updated_at,
  );

  // V2 accepts empty status objects/arrays as an explicit zero-valued sample.
  for (const value of [{}, []] as const) {
    await report({ status: value });
    const sample = await storedStatus();
    assert.deepEqual(JSON.parse(required(sample).status_json), {
      cpu: 0,
      mem: { total: 0, used: 0 },
      swap: { total: 0, used: 0 },
      disk: { total: 0, used: 0 },
    });
    assert.equal(
      required(sample).status_updated_at,
      required(sample).last_seen_at,
    );
    assert.equal((await detail()).status.state, "fresh");
  }
  const beforeInvalid = await storedStatus();
  for (const value of [true, [{ cpu: 1 }], { cpu: -1 }] as const) {
    const reportId = randomUUID();
    await report({ status: value, traffic: { 2: [1, 2] } }, reportId, 422);
    assert.deepEqual(
      await storedStatus(),
      beforeInvalid,
      "Invalid reports cannot change heartbeat or resource sample time",
    );
    assert.equal(
      required(
        await one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM node_report_batch WHERE node_id=1 AND report_id=?",
          reportId,
        ),
      ).n,
      0,
    );
  }
  const snapshotId = randomUUID();
  await report({ online: { 2: 3, 3: 4 }, metrics }, snapshotId);
  await run(
    "UPDATE node_status SET online_updated_at=unixepoch()-180,metrics_updated_at=unixepoch()-500 WHERE node_id=1",
  );
  const expiredOnline = await storedStatus();
  await report({ metrics });
  const metricsOnly = await storedStatus();
  assert.equal(
    required(metricsOnly).online_updated_at,
    required(expiredOnline).online_updated_at,
  );
  assert.equal(
    required(metricsOnly).status_updated_at,
    required(expiredOnline).status_updated_at,
  );
  assert.equal(
    required(metricsOnly).status_json,
    required(expiredOnline).status_json,
  );
  assert.ok(
    required(required(metricsOnly).metrics_updated_at) >
      required(required(expiredOnline).metrics_updated_at),
  );
  assert.equal(
    required(metricsOnly).metrics_updated_at,
    required(metricsOnly).last_seen_at,
  );
  assert.equal((await online()).items.length, 0);
  await report({ online: { 2: 3, 3: 4 }, metrics }, snapshotId);
  assert.deepEqual(
    await storedStatus(),
    metricsOnly,
    "A replay must not refresh heartbeat, resource, metric or online clocks",
  );
  await run(
    "CREATE TRIGGER fixture_unchanged_connection BEFORE UPDATE ON node_online_connection BEGIN SELECT RAISE(ABORT,'unchanged_connection_was_written'); END",
  );
  await run(
    "CREATE TRIGGER fixture_retained_connection BEFORE DELETE ON node_online_connection BEGIN SELECT RAISE(ABORT,'retained_connection_was_deleted'); END",
  );
  await report({ online: { 3: 4, 2: 3 } });
  await run("DROP TRIGGER fixture_unchanged_connection");
  await run("DROP TRIGGER fixture_retained_connection");
  const refreshedOnline = await storedStatus();
  assert.ok(
    required(required(refreshedOnline).online_updated_at) >
      required(required(metricsOnly).online_updated_at),
  );
  assert.equal(
    required(refreshedOnline).metrics_updated_at,
    required(metricsOnly).metrics_updated_at,
  );
  const stableOnline = await online();
  assert.deepEqual(
    stableOnline.items.map((item) => item.user_id),
    [2, 3],
  );
  assert.ok(
    stableOnline.items.every(
      (item) =>
        item.seen_at === required(refreshedOnline).online_updated_at &&
        item.expires_at ===
          required(required(refreshedOnline).online_updated_at) + 180,
    ),
  );
  await report({ online: { 2: 9 } });
  assert.deepEqual(
    (await online()).items.map(({ user_id, connections }) => ({
      user_id,
      connections,
    })),
    [{ user_id: 2, connections: 9 }],
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM node_online_connection WHERE node_id=1",
      ),
    ).n,
    1,
  );
  await run(
    "UPDATE node_status SET online_updated_at=unixepoch()-180 WHERE node_id=1",
  );
  const beforeEmpty = await storedStatus();
  await report({ online: {} });
  const emptyOnline = await storedStatus();
  assert.ok(
    required(required(emptyOnline).online_updated_at) >
      required(required(beforeEmpty).online_updated_at),
  );
  assert.equal(
    required(emptyOnline).status_updated_at,
    required(beforeEmpty).status_updated_at,
  );
  assert.equal(
    required(emptyOnline).metrics_updated_at,
    required(beforeEmpty).metrics_updated_at,
  );
  assert.equal((await online()).items.length, 0);
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM node_online_connection WHERE node_id=1",
      ),
    ).n,
    0,
  );
  console.log(
    "✓ administrator-only projections, independent sample/online clocks, replay and metrics-only expiry, unchanged connection preservation, changed/departed/empty snapshots and exact large totals",
  );

  const connections = Object.fromEntries(
    Array.from({ length: 59 }, (_, index) => [index + 2, index === 2 ? 0 : 2]),
  );
  await report({ status, metrics, online: connections });
  await run("UPDATE v2_user SET banned=1 WHERE id=5");
  await run("UPDATE v2_user SET expired_at=unixepoch()-1 WHERE id=6");
  await run("UPDATE v2_user SET d=transfer_enable WHERE id=7");
  await run("UPDATE v2_user SET group_id=2 WHERE id=8");
  await run("UPDATE v2_user SET plan_id=NULL WHERE id=9");
  const currentOnline = await storedStatus();
  for (const value of [
    null,
    Math.floor(Date.now() / 1000) - 180,
    Math.floor(Date.now() / 1000) + 600,
  ] as const) {
    await run(
      "UPDATE node_status SET online_updated_at=? WHERE node_id=1",
      value,
    );
    assert.equal((await online()).items.length, 0);
    assert.equal((await detail()).connections.users, 0);
  }
  await run(
    "UPDATE node_status SET online_updated_at=? WHERE node_id=1",
    required(currentOnline).online_updated_at,
  );
  const first = await online(),
    second = await online(2);
  assert.equal(first.items.length, 50);
  assert.equal(first.has_more, true);
  assert.equal(second.items.length, 3);
  assert.equal(second.has_more, false);
  assert.deepEqual(
    [...first.items, ...second.items].map((item) => item.user_id),
    [...first.items, ...second.items]
      .map((item) => item.user_id)
      .sort((a, b) => a - b),
    "Online pages share stable user-ID order within one node snapshot",
  );
  assert.equal(
    new Set([...first.items, ...second.items].map((item) => item.user_id)).size,
    53,
  );
  assert.ok(
    first.items.every((item) => ![4, 5, 6, 7, 8, 9].includes(item.user_id)),
  );
  assert.equal((await detail()).connections.users, 53);
  await run("UPDATE v2_server SET group_ids='[2]' WHERE id=1");
  assert.deepEqual(
    (await online()).items.map((item) => item.user_id),
    [8],
  );
  await run("UPDATE v2_server SET group_ids='[1]' WHERE id=1");
  await run("UPDATE v2_server SET enabled=0 WHERE id=1");
  assert.equal((await detail()).node.heartbeat_state, "disabled");
  assert.equal((await detail()).connections.users, 0);
  assert.equal((await online()).items.length, 0);
  await run("UPDATE v2_server SET enabled=1 WHERE id=1");
  await run(
    "UPDATE node_status SET last_seen_at=unixepoch()+999 WHERE node_id=1",
  );
  assert.equal((await detail()).node.heartbeat_state, "invalid");
  assert.equal((await online()).items.length, 0);
  await report({ status, metrics });
  assert.equal((await detail()).connections.users, 53);
  await run(
    "UPDATE node_status SET status_json=? WHERE node_id=1",
    JSON.stringify({ cpu: 999, mem: { used: 12, total: 5 } }),
  );
  const anomaly = await detail();
  assert.equal(required(required(anomaly).status.data).cpu, null);
  assert.ok(anomaly.warnings.includes("invalid_cpu"));
  assert.ok(anomaly.warnings.includes("resource_exceeds_total"));
  await run(
    "UPDATE node_status SET metrics_json='[1,2]',metrics_updated_at=unixepoch() WHERE node_id=1",
  );
  assert.equal((await detail()).metrics.state, "invalid");
  await report({ status, metrics });
  console.log(
    "✓ current authorization, banned/expired/exhausted users, node/group changes, clock anomalies, safe invalid snapshots and 50-row online pagination",
  );

  await run(
    "WITH RECURSIVE seq(id) AS (SELECT 61 UNION ALL SELECT id+1 FROM seq WHERE id<520) INSERT INTO v2_user(id,email,password,uuid,token,plan_id,group_id,transfer_enable,expired_at) SELECT id,'overflow-'||id||'@example.test','fixture',printf('00000000-0000-4000-8000-%012d',id),lower(hex(randomblob(32))),1,1,1000000,unixepoch()+3600 FROM seq",
  );
  await run(
    "INSERT INTO node_online_connection(node_id,user_id,connections) SELECT 1,id,1 FROM v2_user WHERE id>=61",
  );
  const capped = await detail();
  assert.equal(capped.connections.users, 500);
  assert.equal(capped.connections.capped, true);
  assert.equal((await online(11)).items.length, 13);
  await run("DELETE FROM node_online_connection WHERE user_id>=61");
  // Keep identities/history; the temporary D1 database is disposed after this test.
  const plan = await db
    .prepare(
      "EXPLAIN QUERY PLAN SELECT user_id FROM node_online_connection WHERE node_id=1 ORDER BY user_id LIMIT 51",
    )
    .all();
  assert.match(
    JSON.stringify(plan.results),
    /USING PRIMARY KEY \(node_id=\?\)/,
  );
  assert.doesNotMatch(JSON.stringify(plan.results), /TEMP B-TREE/);
  console.log(
    "✓ 500-account summary cap, paged remainder and ordered per-node primary-key lookup",
  );

  if (process.argv.includes("--browser")) {
    const { chromium, expect } = await import("@playwright/test");
    const artifacts = fileURLToPath(
      new URL("../build/node-telemetry-browser/", import.meta.url),
    );
    await mkdir(artifacts, { recursive: true });
    workerServer = await serveWorker({
      worker: () => mf,

      onError: (error) => errors.push(String(error)),
    });
    const origin = workerServer.origin;
    browser = await chromium.launch(browserOptions);
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    await page.context().addCookies([
      {
        name: "xboard_session",
        value: required(h.tokens[0]),
        url: origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => {
      if (new URL(route.request().url()).origin !== origin) {
        external.push(route.request().url());
        return route.abort();
      }
      return route.continue();
    });
    await page.exposeBinding("__csp", (_source, event) =>
      errors.push("CSP " + JSON.stringify(event)),
    );
    await page.addInitScript(() =>
      document.addEventListener("securitypolicyviolation", (event) => {
        void (
          window as typeof window & {
            __csp: (event: { directive: string; uri: string }) => Promise<void>;
          }
        ).__csp({
          directive: event.violatedDirective,
          uri: event.blockedURI,
        });
      }),
    );
    await page.goto(origin + "/admin/servers");
    await page
      .getByRole("button", { name: "操作 Telemetry live", exact: true })
      .click();
    await page
      .getByRole("row")
      .filter({ hasText: "Telemetry live" })
      .getByRole("link", { name: "监控", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "节点监控", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Telemetry live", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("24.5%", { exact: true })).toBeVisible();
    await expect(
      page.getByText("0.12 / 0.34 / 0.56", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("row")).toHaveCount(51);
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    await expect(page.getByRole("row")).toHaveCount(4);
    await expect(page.getByRole("table").locator("tbody strong")).toHaveText(
      second.items.map((item) => item.email),
    );
    await page.getByRole("button", { name: "上一页", exact: true }).click();
    await run(
      "UPDATE node_status SET status_updated_at=unixepoch()-500 WHERE node_id=1",
    );
    await page.getByRole("button", { name: "刷新监控", exact: true }).click();
    await expect(page.getByText("快照已过期", { exact: true })).toBeVisible();
    await expect(page.getByText("在线", { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBe(true);
    await page.screenshot({
      path: join(artifacts, "node-telemetry-mobile.png"),
      fullPage: true,
      animations: "disabled",
    });
    await page
      .getByRole("button", { name: "返回节点列表", exact: true })
      .click();
    await page.getByLabel("搜索监控节点", { exact: true }).fill("Literal %_");
    await page.getByRole("button", { name: "搜索节点", exact: true }).click();
    await expect(page.locator(".telemetry-node")).toHaveCount(1);
    await page.locator(".telemetry-node").click();
    await expect(page.getByText("暂无资源快照", { exact: true })).toBeVisible();
    await expect(page.getByText("暂无运行指标", { exact: true })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBe(true);
    await page.screenshot({
      path: join(artifacts, "node-telemetry-empty-mobile.png"),
      fullPage: true,
      animations: "disabled",
    });
    await page.goto(origin + "/admin/node-telemetry?node_id=999");
    await expect(page.getByRole("alert")).toContainText("节点不存在");
    await page
      .getByRole("button", { name: "返回节点列表", exact: true })
      .click();
    await expect(page.locator(".telemetry-node")).toHaveCount(3);
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    console.log(
      "✓ production Worker/assets/CSP browser: node entry, metric gauges, pagination, stale/empty/error recovery and 390px layouts",
    );
  }
  console.log("Node telemetry tests passed (isolated D1; no external calls).");
} catch (error) {
  if (browser) {
    for (const context of browser.contexts())
      for (const page of context.pages()) {
        console.error("Browser errors:", errors);
        console.error(
          "Page alerts:",
          await page.getByRole("alert").allTextContents(),
        );
      }
  }
  throw error;
} finally {
  await browser?.close();
  await workerServer?.close();
  await h.dispose();
}
