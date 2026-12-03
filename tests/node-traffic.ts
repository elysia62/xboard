import type { AdminNode } from "@xboard/api-client";
import { required } from "./test-types.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { A, harness } from "./harness.ts";
import { serveWorker, browserOptions } from "./worker-server.ts";

const withBrowser = process.argv.includes("--browser");
const h = await harness(4, {}, { assets: withBrowser });
const { api, run, one } = h;
const base = A + "/server/manage";
const list = () => api<AdminNode[]>(base + "/getNodes?all=1", 1);
const get = async (id: number) =>
  required((await list()).find((node) => node.id === id));
const target = (node: AdminNode) => ({
  id: node.id,
  revision: node.revision,
  traffic_revision: node.traffic_revision,
});
const create = async (name: string, patch: Record<string, unknown> = {}) => {
  await api(base + "/save", 1, {
    name,
    type: "vless",
    host: "node.example.test",
    port: 443,
    server_port: 8443,
    group_ids: [1],
    rate_bps: 20000,
    protocol_settings: {
      tls: { enabled: true, server_name: "node.example.test" },
    },
    ...patch,
  });
  return required((await list()).find((node) => node.name === name));
};
const report = async (
  node: number,
  traffic: unknown,
  id: string = randomUUID(),
  expected = 200,
) => {
  const response = await h.mf.dispatchFetch(
    `https://api.test/api/v2/server/report?token=${h.nodeToken}&node_id=${node}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-report-id": id },
      body: JSON.stringify({ traffic }),
    },
  );
  assert.equal(response.status, expected, await response.text());
  return id;
};
const history = async () => ({
  users: (
    await h.db
      .prepare(
        "SELECT id,u,d,config_version,traffic_epoch FROM v2_user ORDER BY id",
      )
      .all()
  ).results,
  events: (await h.db.prepare("SELECT * FROM traffic_event ORDER BY id").all())
    .results,
  daily: (
    await h.db
      .prepare("SELECT * FROM user_traffic_daily ORDER BY user_id,node_id,day")
      .all()
  ).results,
  receipts: (
    await h.db
      .prepare("SELECT * FROM traffic_batch ORDER BY node_id,batch_id")
      .all()
  ).results,
  revisions: (await h.db.prepare("SELECT * FROM revisions ORDER BY key").all())
    .results,
});
const counters = async () =>
  (await h.db.prepare("SELECT * FROM node_traffic ORDER BY node_id").all())
    .results;
let browser: import("@playwright/test").Browser | undefined,
  server: Awaited<ReturnType<typeof serveWorker>> | undefined;
try {
  await h.grant(2);
  const primary = await create("Traffic primary"),
    other = await create("Traffic other", { rate_bps: 0 });
  const alias = await create("Traffic alias", {
    parent_id: primary.id,
    parent_revision: primary.revision,
  });
  assert.equal(primary.u, 0);
  assert.equal(primary.d, 0);
  assert.equal(primary.traffic_revision, 1);
  await api(
    base + "/resetTraffic",
    2,
    { ...target(primary), request_id: randomUUID() },
    403,
  );
  await api(
    base + "/resetTraffic",
    0,
    { ...target(primary), request_id: randomUUID() },
    401,
  );
  for (const invalid of [
    { nodes: [] },
    { nodes: [target(primary), target(primary)] },
    { nodes: [{ ...target(primary), traffic_revision: 0 }] },
    { nodes: [target(primary)], unexpected: true },
    {
      nodes: Array.from({ length: 101 }, (_, i) => ({
        id: i + 1,
        revision: 1,
        traffic_revision: 1,
      })),
    },
  ] as const)
    await api(
      base + "/batchResetTraffic",
      1,
      { request_id: randomUUID(), ...invalid },
      422,
    );
  await api(
    base + "/resetTraffic",
    1,
    { ...target(alias), request_id: randomUUID() },
    409,
  );
  assert.deepEqual(await counters(), []);
  const firstId = await report(primary.id, { 2: [100, 200], 9999: [900, 900] });
  await report(primary.id, { 2: [100, 200], 9999: [900, 900] }, firstId);
  let current = await get(primary.id);
  assert.equal(current.u, 100);
  assert.equal(current.d, 200);
  assert.equal((await get(alias.id)).u, 100);
  assert.equal(
    required(await one<{ u: number }>("SELECT u FROM v2_user WHERE id=2")).u,
    200,
  );
  const zeroId = await report(other.id, { 2: [0, 0] });
  assert.equal(
    await one<{ node_id: number }>(
      "SELECT node_id FROM node_traffic WHERE node_id=?",
      other.id,
    ),
    null,
  );
  await report(other.id, { 2: [0, 0] }, zeroId);
  await report(other.id, { 2: [7, 11] });
  assert.equal(
    (await get(other.id)).u,
    7,
    "Zero billing multiplier still counts physical traffic",
  );
  assert.equal(
    required(await one<{ u: number }>("SELECT u FROM v2_user WHERE id=2")).u,
    200,
  );
  const before = await history(),
    beforeRevision = current.revision;
  const reset = { ...target(current), request_id: randomUUID() };
  const response = await api<{
    nodes: {
      id: number;
      previous_u: number;
      previous_d: number;
      traffic_revision: number;
    }[];
  }>(base + "/resetTraffic", 1, reset);
  assert.deepEqual(
    response.nodes.map(({ id, previous_u, previous_d, traffic_revision }) => ({
      id,
      previous_u,
      previous_d,
      traffic_revision,
    })),
    [{ id: primary.id, previous_u: 100, previous_d: 200, traffic_revision: 2 }],
  );
  current = await get(primary.id);
  assert.equal(current.u, 0);
  assert.equal(current.d, 0);
  assert.equal(current.revision, beforeRevision);
  assert.ok(required(required(current).traffic_reset_at) > 0);
  assert.deepEqual(
    await history(),
    before,
    "Reset keeps user accounting, history, receipts and cache revisions intact",
  );
  await report(primary.id, { 2: [13, 17] });
  assert.deepEqual(
    await api<{
      nodes: {
        id: number;
        previous_u: number;
        previous_d: number;
        traffic_revision: number;
      }[];
    }>(base + "/resetTraffic", 1, reset),
    response,
  );
  assert.equal(
    (await get(primary.id)).u,
    13,
    "A replay cannot wipe traffic after the reset",
  );
  await report(primary.id, { 2: [100, 200], 9999: [900, 900] }, firstId);
  assert.equal(
    (await get(primary.id)).u,
    13,
    "A report replay before reset stays deduplicated",
  );
  await api(
    base + "/resetTraffic",
    1,
    { ...reset, request_id: randomUUID() },
    409,
  );
  await api(
    base + "/resetTraffic",
    1,
    { ...target(await get(other.id)), request_id: reset.request_id },
    409,
  );
  const staleCounters = await counters();
  await api(
    base + "/batchResetTraffic",
    1,
    {
      request_id: randomUUID(),
      nodes: [target(await get(other.id)), target(primary)],
    },
    409,
  );
  assert.deepEqual(
    await counters(),
    staleCounters,
    "One stale target rolls back the whole batch",
  );
  console.log(
    "✓ raw per-node accounting, zero/unknown users, billing multipliers, alias display, authorization and independent idempotent resets",
  );

  const batch = {
    request_id: randomUUID(),
    nodes: [target(await get(primary.id)), target(await get(other.id))],
  };
  const auditBefore = required(
    await one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM audit_log WHERE action='server.reset_traffic'",
    ),
  ).n;
  const resetResponses = await Promise.all(
    Array.from({ length: 6 }, () =>
      api<{
        nodes: {
          id: number;
          previous_u: number;
          previous_d: number;
          traffic_revision: number;
        }[];
      }>(base + "/batchResetTraffic", 1, batch),
    ),
  );
  assert.ok(
    resetResponses.every(
      (value) => JSON.stringify(value) === JSON.stringify(resetResponses[0]),
    ),
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM audit_log WHERE action='server.reset_traffic'",
      ),
    ).n,
    auditBefore + 1,
  );
  assert.ok(
    (await counters()).every((value) => value.u === 0 && value.d === 0),
  );
  // Reports and resets serialize at their actual transaction boundary. All bytes
  // belong either to the pre-reset receipt or to the surviving counter, never neither.
  const raceTarget = target(await get(primary.id));
  const [race] = await Promise.all([
    api<{
      nodes: {
        id: number;
        previous_u: number;
        previous_d: number;
        traffic_revision: number;
      }[];
    }>(base + "/resetTraffic", 1, { ...raceTarget, request_id: randomUUID() }),
    report(primary.id, { 2: [29, 31] }),
  ]);
  current = await get(primary.id);
  assert.equal(required(race.nodes[0]).previous_u + current.u, 29);
  assert.equal(required(race.nodes[0]).previous_d + current.d, 31);
  await run(
    "CREATE TRIGGER fixture_node_traffic_failure BEFORE UPDATE ON node_traffic WHEN OLD.node_id=? BEGIN SELECT RAISE(ABORT,'fixture_failure'); END".replace(
      "?",
      String(other.id),
    ),
  );
  const failing = {
    request_id: randomUUID(),
    nodes: [target(await get(primary.id)), target(await get(other.id))],
  };
  const saved = await counters();
  await api<{
    nodes: {
      id: number;
      previous_u: number;
      previous_d: number;
      traffic_revision: number;
    }[];
  }>(base + "/batchResetTraffic", 1, failing, 422);
  assert.deepEqual(await counters(), saved);
  assert.equal(
    await one<{ request_id: string }>(
      "SELECT request_id FROM node_admin_operation WHERE request_id=?",
      failing.request_id,
    ),
    null,
  );
  const beforeFailedReport = await history();
  const retryId = randomUUID();
  await report(other.id, { 2: [41, 43] }, retryId, 422);
  assert.deepEqual(
    await history(),
    beforeFailedReport,
    "Counter failure rolls back billing and report receipts too",
  );
  await run("DROP TRIGGER fixture_node_traffic_failure");
  await report(other.id, { 2: [41, 43] }, retryId);
  await api<{
    nodes: {
      id: number;
      previous_u: number;
      previous_d: number;
      traffic_revision: number;
    }[];
  }>(base + "/batchResetTraffic", 1, failing);
  await run(
    "UPDATE node_traffic SET u=? WHERE node_id=?",
    Number.MAX_SAFE_INTEGER,
    other.id,
  );
  const overflowHistory = await history();
  const overflowId = randomUUID();
  await report(other.id, { 2: [1, 0] }, overflowId, 422);
  assert.deepEqual(
    await history(),
    overflowHistory,
    "Counter overflow cannot partially charge the user",
  );
  await api<{
    nodes: {
      id: number;
      previous_u: number;
      previous_d: number;
      traffic_revision: number;
    }[];
  }>(base + "/resetTraffic", 1, {
    ...target(await get(other.id)),
    request_id: randomUUID(),
  });
  await report(other.id, { 2: [1, 0] }, overflowId);
  assert.equal((await get(other.id)).u, 1);
  const copied = await api<{ id: number }>(base + "/copy", 1, {
    id: primary.id,
    revision: current.revision,
    name: "Traffic copied",
    request_id: randomUUID(),
  });
  assert.equal((await get(copied.id)).u, 0);
  assert.equal((await get(copied.id)).traffic_revision, 1);
  await api<{
    nodes: {
      id: number;
      previous_u: number;
      previous_d: number;
      traffic_revision: number;
    }[];
  }>(base + "/resetTraffic", 1, {
    ...target(await get(copied.id)),
    request_id: randomUUID(),
  });
  assert.equal(
    (await get(copied.id)).traffic_revision,
    2,
    "A never-used node can establish a reset boundary",
  );
  assert.deepEqual(
    (await h.db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  console.log(
    "✓ concurrent reset/report boundary, duplicate reset audits, all-or-nothing batches, failure rollback/retry, independent copies and foreign keys",
  );

  if (withBrowser) {
    const { chromium, expect } = await import("@playwright/test");
    const errors: string[] = [];
    server = await serveWorker({
      worker: () => h.mf,

      onError: (error) => errors.push(String(error)),
    });
    browser = await chromium.launch(browserOptions);
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.context().addCookies([
      {
        name: "xboard_session",
        value: required(h.tokens[0]),
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === required(server).origin
        ? route.continue()
        : route.abort(),
    );
    await report(primary.id, { 2: [1024, 2048] });
    await page.goto(server.origin + "/admin/servers");
    const row = page
      .getByRole("row")
      .filter({ has: page.getByText("Traffic primary", { exact: true }) });
    await expect(
      row.locator('[data-label="流量使用"]').getByText("3 KB", { exact: true }),
    ).toBeVisible();
    await row
      .getByRole("button", { name: "操作 Traffic primary", exact: true })
      .click();
    await row.getByRole("button", { name: "重置流量", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText(/用户已用额度/)).toBeVisible();
    await mkdir("build/node-traffic-browser", { recursive: true });
    await page.screenshot({
      path: "build/node-traffic-browser/reset-mobile.png",
    });
    await dialog
      .getByRole("button", { name: "确认重置流量", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    await expect(
      row.locator('[data-label="流量使用"]').getByText("0 B", { exact: true }),
    ).toBeVisible();
    const aliasRow = page
      .getByRole("row")
      .filter({ has: page.getByText("Traffic alias", { exact: true }) });
    await aliasRow
      .getByRole("button", { name: "操作 Traffic alias", exact: true })
      .click();
    await expect(
      aliasRow.getByRole("button", { name: "重置流量", exact: true }),
    ).toBeDisabled();
    await page.keyboard.press("Escape");
    await page.getByLabel("选择节点 Traffic primary", { exact: true }).check();
    await page.getByLabel("选择节点 Traffic other", { exact: true }).check();
    await page
      .getByRole("button", { name: "批量重置流量", exact: true })
      .click();
    await expect(dialog.getByText(/#.*Traffic primary/)).toBeVisible();
    await dialog
      .getByRole("button", { name: "确认重置流量", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    assert.deepEqual(errors, []);
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    console.log(
      "✓ 390px node totals, individual/batch resets and alias restrictions against the unified Worker/assets",
    );
  }
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
