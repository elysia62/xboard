import type { AdminNode, SubscriptionNode } from "@xboard/api-client";
import { required } from "./test-types.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { A, U, harness, nodeEditInput } from "./harness.ts";
import { serveWorker, browserOptions } from "./worker-server.ts";

const withBrowser = process.argv.includes("--browser");
const h = await harness(4, {}, { assets: withBrowser });
const base = A + "/server/manage";
const list = () => h.api<AdminNode[]>(base + "/getNodes?all=1", 1);
const get = async (id: number) =>
  required((await list()).find((node) => node.id === id));
const revision = async () =>
  required(
    await h.one<{ value: number }>(
      "SELECT value FROM revisions WHERE key='nodes'",
    ),
  ).value;
const save = async (
  name: string,
  fields: Record<string, unknown> = {},
  expected = 200,
  uid = 1,
) => {
  await h.api(
    base + "/save",
    uid,
    {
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
      ...fields,
    },
    expected,
  );
};
const create = async (name: string, fields: Record<string, unknown> = {}) => {
  await save(name, fields);
  return required((await list()).find((node) => node.name === name));
};
const update = async (id: number, fields: Record<string, unknown> = {}) => {
  const node = await get(id);
  await h.api(base + "/save", 1, {
    ...nodeEditInput(node),
    ...fields,
    request_id: randomUUID(),
  });
};
const report = async (
  id: number,
  u: number,
  d: number,
  reportId: string = randomUUID(),
  expected = 200,
) => {
  const response = await h.mf.dispatchFetch(
    `https://api.test/api/v2/server/report?token=${h.nodeToken}&node_id=${id}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-report-id": reportId },
      body: JSON.stringify({ traffic: { 2: [u, d] } }),
    },
  );
  assert.equal(response.status, expected, await response.text());
  return reportId;
};
const reset = async (id: number) => {
  const node = await get(id);
  const input = {
    id,
    revision: node.revision,
    traffic_revision: node.traffic_revision,
    request_id: randomUUID(),
  };
  await h.api(base + "/resetTraffic", 1, input);
  return input;
};
let browser: import("@playwright/test").Browser | undefined,
  server: Awaited<ReturnType<typeof serveWorker>> | undefined;
try {
  await h.grant(2);
  const token = required(
    await h.one<{ token: string }>("SELECT token FROM v2_user WHERE id=2"),
  ).token;
  const subscription = (etag?: string | null) =>
    h.mf.dispatchFetch(
      `https://api.test/api/v1/client/subscribe?token=${token}&flag=sing_box`,
      etag ? { headers: { "if-none-match": etag } } : {},
    );
  const visible = async () =>
    (await h.api<SubscriptionNode[]>(U + "/server/fetch", 2)).map((n) => n.id);
  const unlimited = await create("Unlimited");
  const primary = await create("Quota primary", { transfer_enable: 1000 });
  const alias = await create("Quota alias", {
    parent_id: primary.id,
    parent_revision: primary.revision,
    transfer_enable: 9000,
  });
  assert.equal(alias.transfer_enable, 1000);
  for (const value of [-1, 0.5, "100", Number.MAX_SAFE_INTEGER + 1] as const)
    await save("Invalid quota", { transfer_enable: value }, 422);
  await save("Forbidden quota", { transfer_enable: 1 }, 403, 2);
  await assert.rejects(
    h.run("UPDATE v2_server SET transfer_enable=-1 WHERE id=?", primary.id),
  );
  await assert.rejects(
    h.run("UPDATE v2_server SET transfer_enable=1 WHERE id=?", alias.id),
    /invalid_alias_config/,
  );

  const before = await subscription();
  assert.equal(before.status, 200);
  const beforeText = await before.text();
  assert.ok(
    beforeText.includes("Quota primary") && beforeText.includes("Quota alias"),
  );
  assert.equal((await subscription(before.headers.get("etag"))).status, 304);
  const initialRevision = await revision();
  await report(primary.id, 400, 500);
  assert.equal(
    await revision(),
    initialRevision,
    "Below-quota reports keep caches warm",
  );
  assert.ok((await visible()).includes(alias.id));
  assert.equal((await get(primary.id)).u, 400);
  assert.equal(
    required(await h.one<{ u: number }>("SELECT u FROM v2_user WHERE id=2")).u,
    800,
    "Quota uses raw, not billed bytes",
  );
  const crossingId = await report(primary.id, 50, 50);
  assert.equal(await revision(), initialRevision + 1);
  assert.deepEqual(await visible(), [unlimited.id]);
  const after = await subscription(before.headers.get("etag"));
  assert.equal(
    after.status,
    200,
    "A stale ETag must not hide quota exhaustion",
  );
  const afterText = await after.text();
  assert.ok(
    !afterText.includes("Quota primary") && !afterText.includes("Quota alias"),
  );
  await report(primary.id, 50, 50, crossingId);
  assert.equal(
    await revision(),
    initialRevision + 1,
    "Report retries do not re-invalidate",
  );
  await report(primary.id, 10, 0);
  assert.equal(
    await revision(),
    initialRevision + 1,
    "Already exhausted reports are still accounted",
  );
  const usage = await h.one<{ u: number; d: number }>(
    "SELECT u,d FROM v2_user WHERE id=2",
  );
  const resetInput = await reset(primary.id);
  assert.equal(await revision(), initialRevision + 2);
  assert.deepEqual(
    await h.one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=2"),
    usage,
  );
  assert.ok((await visible()).includes(alias.id));
  const restored = await subscription(after.headers.get("etag"));
  assert.equal(restored.status, 200);
  assert.ok((await restored.text()).includes("Quota alias"));
  await report(primary.id, 1000, 0);
  const exhaustedRevision = await revision();
  await h.api(base + "/resetTraffic", 1, resetInput);
  assert.equal(
    await revision(),
    exhaustedRevision,
    "Replaying an old reset cannot reopen quota",
  );
  assert.ok(!(await visible()).includes(primary.id));

  await update(primary.id, { transfer_enable: 2000 });
  assert.equal((await get(alias.id)).transfer_enable, 2000);
  assert.ok((await visible()).includes(alias.id));
  await update(primary.id, { transfer_enable: undefined });
  assert.equal(
    (await get(primary.id)).transfer_enable,
    2000,
    "Legacy saves preserve quota",
  );
  await update(primary.id, { transfer_enable: 500 });
  assert.ok(!(await visible()).includes(alias.id));
  await update(primary.id, { transfer_enable: null });
  assert.equal((await get(primary.id)).transfer_enable, 0);
  assert.ok((await visible()).includes(alias.id));
  const unlimitedRevision = await revision();
  await reset(primary.id);
  await report(unlimited.id, 10, 10);
  assert.equal(
    await revision(),
    unlimitedRevision,
    "Unlimited traffic and resets keep caches warm",
  );

  await update(primary.id, { transfer_enable: 1 });
  const copy = await h.api<{ id: number }>(base + "/copy", 1, {
    id: primary.id,
    revision: (await get(primary.id)).revision,
    name: "Quota copy",
    request_id: randomUUID(),
  });
  assert.equal((await get(copy.id)).transfer_enable, 1);
  assert.equal((await get(copy.id)).u, 0);
  const insertNode = await create("Quota first report", {
    transfer_enable: 1,
    rate_bps: 0,
  });
  let prior = await revision();
  await report(insertNode.id, 1, 0);
  assert.equal(
    await revision(),
    prior + 1,
    "First counter insert can cross quota",
  );
  prior = await revision();
  await h.run("DELETE FROM node_traffic WHERE node_id=?", insertNode.id);
  assert.equal(await revision(), prior + 1);
  assert.ok((await visible()).includes(insertNode.id));

  // A failed ingestion must not publish a revision or any accounting side effects.
  await h.run(
    "CREATE TRIGGER reject_quota_test BEFORE INSERT ON node_traffic WHEN NEW.node_id=" +
      insertNode.id +
      " BEGIN SELECT RAISE(ABORT,'quota_test'); END",
  );
  prior = await revision();
  const failedId = await report(insertNode.id, 1, 0, randomUUID(), 422);
  assert.equal(await revision(), prior);
  assert.equal(
    await h.one<{
      node_id: number;
      batch_id: string;
      payload_hash: string;
      created_at: number;
      ingest_owner: string;
    }>(
      "SELECT * FROM traffic_batch WHERE node_id=? AND batch_id=?",
      insertNode.id,
      failedId,
    ),
    null,
  );
  await h.run("DROP TRIGGER reject_quota_test");
  await report(insertNode.id, 1, 0, failedId);
  assert.equal(await revision(), prior + 1);

  await update(primary.id, { transfer_enable: Number.MAX_SAFE_INTEGER });
  await h.run(
    "UPDATE node_traffic SET u=?,d=? WHERE node_id=?",
    Number.MAX_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER,
    primary.id,
  );
  assert.ok(
    !(await visible()).includes(alias.id),
    "Large upload/download counters compare without JS sum overflow",
  );
  await h.api(base + "/batchResetTraffic", 1, {
    request_id: randomUUID(),
    nodes: await Promise.all(
      [primary.id, insertNode.id].map(async (id) => {
        const node = await get(id);
        return {
          id,
          revision: node.revision,
          traffic_revision: node.traffic_revision,
        };
      }),
    ),
  });
  assert.ok((await visible()).includes(alias.id));

  const imported = await create("Imported counter identity", {
    transfer_enable: 500,
  });
  await h.run(
    "INSERT INTO node_traffic(node_id,u,d) VALUES(?,400,100)",
    imported.id,
  );
  await save(
    "Imported counter identity",
    {
      id: imported.id,
      revision: imported.revision,
      parent_id: unlimited.id,
      parent_revision: (await get(unlimited.id)).revision,
    },
    409,
  );
  assert.equal((await get(imported.id)).parent_id, null);
  assert.equal((await get(imported.id)).u, 400);

  const racing = await create("Quota concurrent reports", {
    transfer_enable: 1000,
  });
  prior = await revision();
  await Promise.all([report(racing.id, 300, 300), report(racing.id, 200, 200)]);
  assert.equal(await revision(), prior + 1);
  assert.equal((await get(racing.id)).u, 500);
  assert.ok(!(await visible()).includes(racing.id));

  if (withBrowser) {
    const { chromium, expect } = await import("@playwright/test");
    const errors: string[] = [];
    server = await serveWorker({
      worker: () => h.mf,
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
    await page.goto(server.origin + "/admin/servers");
    const row = page
      .getByRole("row")
      .filter({ has: page.getByText("Quota primary", { exact: true }) });
    await row
      .getByRole("button", { name: "操作 Quota primary", exact: true })
      .click();
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog
      .locator('input[name="transfer_enable"]')
      .fill(String(1024 / 1024 ** 3));
    await dialog.getByRole("button", { name: "提交", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(row.getByText("上限 1 KB", { exact: true })).toBeVisible();
    await report(primary.id, 1024, 0);
    await page.reload();
    await expect(row.getByText("流量已达上限", { exact: true })).toBeVisible();
    await row
      .getByRole("button", { name: "操作 Quota primary", exact: true })
      .click();
    await row.getByRole("button", { name: "重置流量", exact: true }).click();
    await dialog
      .getByRole("button", { name: "确认重置流量", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    await expect(row.getByText("流量已达上限", { exact: true })).toHaveCount(0);
    const aliasRow = page
      .getByRole("row")
      .filter({ has: page.getByText("Quota alias", { exact: true }) });
    await aliasRow
      .getByRole("button", { name: "操作 Quota alias", exact: true })
      .click();
    await aliasRow.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(
      dialog.locator('input[name="transfer_enable"]'),
    ).toBeDisabled();
    await expect(dialog.locator('input[name="transfer_enable"]')).toHaveValue(
      String(1024 / 1024 ** 3),
    );
    assert.deepEqual(errors, []);
  }
  console.log(
    "✓ node quota boundaries, aliases, cache/ETag invalidation, atomic reports, resets, copies, legacy input and safe integer limits" +
      (withBrowser ? "; mobile admin editing and recovery" : ""),
  );
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
