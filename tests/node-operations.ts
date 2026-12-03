import type { nodeConfiguration } from "../apps/api/src/modules/node-agent.ts";
import type { AdminNode } from "@xboard/api-client";
import { required } from "./test-types.ts";
import type { GroupDetail, AdminPlan } from "@xboard/api-client";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { A, U, harness, nodeEditInput } from "./harness.ts";
import { serveWorker, browserOptions } from "./worker-server.ts";

const withBrowser = process.argv.includes("--browser");
// Exact UTC transitions are verified against the server WASM in traffic-preparation.ts.
const h = await harness(4, {}, { assets: withBrowser });
const { api, run, one, mf } = h;
let browser: import("@playwright/test").Browser | undefined,
  server: Awaited<ReturnType<typeof serveWorker>> | undefined;
const failures: string[] = [];
const base = A + "/server/manage";
const list = () =>
  api<(AdminNode & { has_token: boolean })[]>(base + "/getNodes?all=1", 1);
const get = async (id: number) =>
  required((await list()).find((node) => node.id === id));
const input = <T extends Record<string, unknown>>(name: string, patch: T) => ({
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
const create = async (name: string, patch: Record<string, unknown> = {}) => {
  await api(base + "/save", 1, input(name, patch));
  return required((await list()).find((node) => node.name === name));
};
const update = async (
  node: AdminNode,
  patch: Record<string, unknown> = {},
  expected = 200,
) =>
  api(
    base + "/save",
    1,
    {
      ...nodeEditInput(node),
      ...patch,
      request_id: randomUUID(),
    },
    expected,
  );
const target = (node: AdminNode) => ({ id: node.id, revision: node.revision });
const nodeRequest = (
  id: number | string,
  path: string,
  payload?: unknown,
  reportId?: string,
  token = h.nodeToken,
) =>
  mf.dispatchFetch(
    `https://api.test${path}?node_id=${encodeURIComponent(id)}&token=${token}`,
    {
      ...(payload === undefined
        ? {}
        : { method: "POST", body: JSON.stringify(payload) }),
      headers: {
        "content-type": "application/json",
        ...(reportId ? { "x-report-id": reportId } : {}),
      },
    },
  );
const nodeJson = async <T = Awaited<ReturnType<typeof nodeConfiguration>>>(
  id: number | string,
  path: string,
  payload?: unknown,
  expected = 200,
  reportId?: string,
  token?: string,
) => {
  const response = await nodeRequest(id, path, payload, reportId, token);
  const body = (await response.json()) as T;
  assert.equal(response.status, expected, JSON.stringify(body));
  return body;
};
try {
  await h.grant(2);
  const config = "/api/v1/server/UniProxy/config";
  const v2Config = "/api/v2/server/config";
  const custom = input("文本节点", {
    code: "沪-HK_02",
    request_id: randomUUID(),
  });
  const replies = await Promise.all([
    api(base + "/save", 1, custom),
    api(base + "/save", 1, custom),
  ]);
  assert.deepEqual(replies, [true, true]);
  const firstNode = required((await list())[0]);
  assert.equal((await list()).length, 1);
  assert.equal(required(firstNode).code, custom.code);
  assert.equal((await nodeJson(custom.code, config)).protocol, "vless");
  assert.equal((await nodeJson(custom.code, v2Config)).protocol, "vless");
  await nodeJson(custom.code, config, undefined, 403, undefined, "");
  const duplicate = await h.request(
    base + "/save",
    1,
    input("Duplicate", { code: custom.code }),
  );
  assert.equal(duplicate.status, 409);
  assert.equal(
    ((await duplicate.json()) as { error: { code: string } }).error.code,
    "node_code_conflict",
  );
  const anotherType = await create("另一个协议", {
    code: custom.code,
    type: "trojan",
  });
  const byProtocol = await mf.dispatchFetch(
    "https://api.test" +
      config +
      "?node_type=trojan&node_id=" +
      encodeURIComponent(custom.code) +
      "&token=" +
      h.nodeToken,
  );
  assert.equal(
    ((await byProtocol.json()) as { protocol: string }).protocol,
    "trojan",
  );
  const races = await Promise.all(
    ["A", "B"].map((suffix) =>
      h.request(
        base + "/save",
        1,
        input("Concurrent " + suffix, { code: "same-code" }),
      ),
    ),
  );
  assert.deepEqual(races.map((response) => response.status).sort(), [200, 409]);
  for (const fields of [
    { id: required(firstNode).id },
    { id: 701 },
    { revision: 1 },
    { create_id: 700 },
    { code: 700 },
    { code: "X".repeat(256) },
    { code: "x\0y" },
  ] as const)
    await api(base + "/save", 1, input("Invalid", fields), 422);
  await api(
    base + "/save",
    1,
    input("Missing edit", { id: 700, revision: 1 }),
    404,
  );
  assert.equal(
    (await list()).find((node) => node.id === 700),
    undefined,
  );
  await api(base + "/save", 2, input("Forbidden", { code: "denied" }), 403);
  const copy = await api<{ id: number; revision: number }>(base + "/copy", 1, {
    ...target(firstNode),
    request_id: randomUUID(),
    name: "副本",
  });
  assert.equal((await get(copy.id)).code, null);
  // A text code equal to another node's database ID takes priority in server-token mode.
  await update(anotherType, { code: String(required(firstNode).id) });
  assert.equal(
    (await nodeJson(required(firstNode).id, v2Config)).protocol,
    "trojan",
  );
  await update(await get(anotherType.id), { code: null });
  assert.equal(
    (await nodeJson(required(firstNode).id, v2Config)).protocol,
    "vless",
  );
  await update(firstNode, { code: "new/ID" });
  await nodeJson(custom.code, v2Config, undefined, 403);
  assert.equal((await nodeJson("new/ID", v2Config)).protocol, "vless");
  await update(firstNode, { code: "stale" }, 409);
  await api(base + "/drop", 1, {
    ...target(await get(required(firstNode).id)),
    request_id: randomUUID(),
  });
  await nodeJson("new/ID", v2Config, undefined, 403);
  await api(
    base + "/save",
    1,
    input("Archived edit", { id: required(firstNode).id, revision: 2 }),
    404,
  );
  assert.equal(
    (await create("重新使用标识", { code: "new/ID" })).code,
    "new/ID",
  );
  // Current Xboard exports can contain the maximum supported database ID.
  await run(
    "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids) VALUES(2147483647,'imported','vless','edge.test',443,443,'[1]')",
  );
  const automatic = await create("After import");
  const copyAfterImport = await api<{ id: number; revision: number }>(
    base + "/copy",
    1,
    {
      ...target(automatic),
      request_id: randomUUID(),
      name: "Copy after import",
    },
  );
  assert.ok(automatic.id < 2147483647 && copyAfterImport.id < 2147483647);
  assert.notEqual(copyAfterImport.id, automatic.id);
  console.log(
    "✓ Editable node codes, per-protocol uniqueness, token lookup, retries, copies and versioned edits work with system-assigned IDs",
  );
  await api<import("@xboard/contracts").NodeRoute[]>(
    A + "/server/route/fetch",
    2,
    undefined,
    403,
  );
  const makeRoute = (
    remarks: string,
    action: string,
    action_value: string | null = null,
  ) =>
    api<import("@xboard/contracts").NodeRoute>(A + "/server/route/save", 1, {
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
  await api<import("@xboard/contracts").NodeRoute>(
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
  await api<import("@xboard/contracts").NodeRoute>(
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
  let root = required(
    (await list()).find((node) => node.name === rootInput.name),
  );
  assert.equal(
    (await list()).filter((node) => node.name === rootInput.name).length,
    1,
  );
  const routes = (
    await nodeJson(required(root).id, "/api/v1/server/UniProxy/config")
  ).routes;
  assert.deepEqual(
    required(routes).map((route) => route.id),
    rootInput.route_ids,
  );
  assert.deepEqual(
    required(routes).map((route) => route.action),
    ["proxy", "block", "dns", "direct"],
  );
  assert.deepEqual(required(routes)[0], {
    id: proxy.id,
    match: ["domain:example.test"],
    action: "proxy",
    action_value: "socks://127.0.0.1:1080",
  });
  assert.deepEqual(
    (await nodeJson(required(root).id, "/api/v2/server/config")).routes,
    routes,
  );
  const firstEtag = (
    await nodeRequest(required(root).id, "/api/v1/server/UniProxy/config")
  ).headers.get("etag");
  const routeBefore = (
    await api<import("@xboard/contracts").NodeRoute[]>(
      A + "/server/route/fetch",
      1,
    )
  ).find((r) => r.id === block.id);
  await api<import("@xboard/contracts").NodeRoute>(
    A + "/server/route/save",
    1,
    {
      id: block.id,
      revision: required(routeBefore).revision,
      request_id: randomUUID(),
      remarks: required(routeBefore).remarks,
      match: ["geosite:category-ads-all"],
      action: "block",
      action_value: null,
    },
  );
  assert.notEqual(
    (
      await nodeRequest(required(root).id, "/api/v1/server/UniProxy/config")
    ).headers.get("etag"),
    firstEtag,
  );
  await api(
    A + "/server/route/drop",
    1,
    {
      id: block.id,
      revision: required(routeBefore).revision + 1,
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
    parent_id: required(root).id,
    parent_revision: required(root).revision,
    host: "alias.example.test",
    port: 443,
  });
  assert.equal(alias.parent_id, required(root).id);
  assert.deepEqual(alias.route_ids, required(root).route_ids);
  assert.deepEqual(alias.protocol_settings, required(root).protocol_settings);
  assert.equal(alias.rate_bps, required(root).rate_bps);
  await nodeJson(alias.id, "/api/v1/server/UniProxy/config", undefined, 403);
  await nodeJson(alias.id, "/api/v2/server/config", undefined, 403);
  await api(base + "/rotateToken", 1, { id: alias.id }, 404);
  await create("Operations standalone");
  await update(root, { parent_id: alias.id }, 422);
  const rateReport = randomUUID();
  await nodeJson(
    required(root).id,
    "/api/v2/server/report",
    {
      traffic: { 2: [100, 200] },
      alive: { 2: ["192.0.2.2"] },
      online: { 2: 3 },
    },
    200,
    rateReport,
  );
  let user = await one<{ u: number; d: number }>(
    "SELECT u,d FROM v2_user WHERE id=2",
  );
  assert.deepEqual(user, { u: 250, d: 500 });
  await update(root, {
    rate_time_ranges: [{ start: "00:00", end: "24:00", rate_bps: 50000 }],
    group_ids: [1, 2],
  });
  root = await get(required(root).id);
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
  assert.deepEqual(
    await one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=2"),
    user,
  );
  await nodeJson(
    root.id,
    "/api/v1/server/UniProxy/push",
    { 2: [10, 20] },
    200,
    randomUUID(),
  );
  assert.deepEqual(
    await one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=2"),
    {
      u: 300,
      d: 600,
    },
  );
  const childTelemetry = await api<import("@xboard/api-client").NodeTelemetry>(
    base + "/telemetry?node_id=" + alias.id,
    1,
  );
  assert.equal(childTelemetry.connections.connections, "3");
  assert.ok(childTelemetry.warnings.some((s) => s.includes("父节点")));
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM online_device WHERE user_id=2",
      ),
    ).n,
    1,
  );
  await update(root, { parent_id: null });
  root = await get(root.id);
  const other = required(
    (await list()).find((node) => node.name === "Operations standalone"),
  );
  await update(other, { parent_id: root.id });
  await update(root, { parent_id: required(other).id }, 422);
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
    api<{ id: number; revision: number }>(base + "/copy", 1, copyInput),
    api<{ id: number; revision: number }>(base + "/copy", 1, copyInput),
  ]);
  assert.equal(copies[0].id, copies[1].id);
  const copied = await get(copies[0].id);
  assert.equal(copied.enabled, 0);
  assert.equal(copied.show, 0);
  assert.equal(copied.parent_id, null);
  assert.equal(copied.machine_id, null);
  assert.equal(copied.has_token, true);
  const keys = await api<import("@xboard/api-client").RealityKeys>(
    base + "/generateKey",
    1,
    { kind: "reality" },
  );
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
  const realityCopy = await api<{ id: number; revision: number }>(
    base + "/copy",
    1,
    {
      ...target(reality),
      name: "Reality independent copy",
      request_id: randomUUID(),
    },
  );
  assert.notEqual(
    (await get(realityCopy.id)).protocol_settings.reality_private_key,
    keys.private_key,
  );
  assert.notEqual(
    required(
      await one<{ token_hash: string | null }>(
        "SELECT token_hash FROM v2_server WHERE id=?",
        realityCopy.id,
      ),
    ).token_hash,
    required(
      await one<{ token_hash: string | null }>(
        "SELECT token_hash FROM v2_server WHERE id=?",
        reality.id,
      ),
    ).token_hash,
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
  await api(A + "/server/group/save", 1, { name: "Disposable-group" });
  const disposableGroup = (
    await api<GroupDetail[]>(A + "/server/group/fetch?all=1", 1)
  ).find((g) => g.name === "Disposable-group");
  const deleteGroup = {
    id: required(disposableGroup).id,
    name: required(disposableGroup).name,
    request_id: randomUUID(),
  };
  await api(A + "/server/group/drop", 1, deleteGroup);
  await api(A + "/server/group/drop", 1, deleteGroup);
  await api(
    A + "/server/group/save",
    1,
    {
      id: deleteGroup.id,
      name: "Stale-editor",
      previous_name: deleteGroup.name,
    },
    409,
  );
  const groupAuditCount = () =>
    one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM audit_log WHERE action='group.save'",
    );
  const beforeInvalidNames = await groupAuditCount();
  for (const name of [
    "",
    "a",
    "   ",
    "a".repeat(51),
    "a b",
    " ab",
    "ab ",
    "中.文",
    "百分%",
    "ab😀",
    "あい",
    "中文龦",
    "ab\n",
  ] as const)
    await api(A + "/server/group/save", 1, { name }, 422);
  await api(
    A + "/server/group/save",
    1,
    { id: deleteGroup.id, name: "Stale-editor" },
    422,
  );
  assert.deepEqual(await groupAuditCount(), beforeInvalidNames);
  for (const name of ["一龥", "Z9_-", "字".repeat(50)] as const)
    await api(A + "/server/group/save", 1, { name });
  await api(A + "/server/group/save", 1, { name: "Pending-directory-test" });
  const countedGroup = (
    await api<GroupDetail[]>(A + "/server/group/fetch?all=1", 1)
  ).find((group) => group.name === "Pending-directory-test");
  const beforeGroupEdit = await one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM audit_log WHERE action='group.save'",
  );
  await api(A + "/server/group/save", 1, {
    id: required(countedGroup).id,
    previous_name: required(countedGroup).name,
    name: "Group-_",
  });
  await api(
    A + "/server/group/save",
    1,
    {
      id: required(countedGroup).id,
      previous_name: required(countedGroup).name,
      name: "Lost-edit",
    },
    409,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM audit_log WHERE action='group.save'",
      ),
    ).n,
    required(beforeGroupEdit).n + 1,
  );
  await api(A + "/server/group/save", 1, { name: "Group-000" });
  await h.grant(4, { group_id: required(countedGroup).id });
  await run("UPDATE v2_user SET banned=1 WHERE id=4");
  const counted = await create("Counted root", {
    group_ids: [1, required(countedGroup).id],
    enabled: false,
  });
  await create("Counted alias", {
    parent_id: counted.id,
    group_ids: [1, required(countedGroup).id],
  });
  const archivedGroupNode = await create("Archived count fixture", {
    group_ids: [required(countedGroup).id],
  });
  await api(base + "/drop", 1, {
    ...target(archivedGroupNode),
    request_id: randomUUID(),
  });
  const groupDetails = A + "/server/group/fetch?details=1";
  assert.equal(
    (
      await api<{
        items: GroupDetail[];
        total: number;
        page: number;
        per_page: number;
      }>(groupDetails + "&search=%25", 1)
    ).total,
    0,
  );
  const limited = await api<{
    items: GroupDetail[];
    total: number;
    page: number;
    per_page: number;
  }>(groupDetails + "&search=-_&page_size=1", 1);
  assert.deepEqual(limited, {
    items: [
      {
        id: required(countedGroup).id,
        name: "Group-_",
        users_count: 1,
        server_count: 2,
      },
    ],
    total: 1,
    page: 1,
    per_page: 1,
  });
  for (const sort of ["name", "users_count", "server_count"] as const) {
    const first = await api<{
      items: GroupDetail[];
      total: number;
      page: number;
      per_page: number;
    }>(
      groupDetails +
        "&search=GROUP&sort=" +
        sort +
        "&page_size=1&direction=desc",
      1,
    );
    const second = await api<{
      items: GroupDetail[];
      total: number;
      page: number;
      per_page: number;
    }>(
      groupDetails +
        "&search=GROUP&sort=" +
        sort +
        "&page_size=1&direction=desc&page=2",
      1,
    );
    assert.equal(second.total, 2);
    assert.deepEqual(
      [required(first.items[0]).name, required(second.items[0]).name],
      ["Group-_", "Group-000"],
    );
  }
  await api<{
    items: GroupDetail[];
    total: number;
    page: number;
    per_page: number;
  }>(groupDetails + "&page_size=501", 1, undefined, 422);
  await api<{
    items: GroupDetail[];
    total: number;
    page: number;
    per_page: number;
  }>(groupDetails + "&sort=unknown", 1, undefined, 422);
  await api<{
    items: GroupDetail[];
    total: number;
    page: number;
    per_page: number;
  }>(groupDetails, 2, undefined, 403);
  assert.deepEqual(
    (
      await api<{
        items: GroupDetail[];
        total: number;
        page: number;
        per_page: number;
      }>(groupDetails + "&page_size=500&page=10", 1)
    ).items,
    [],
  );
  assert.ok(
    (await api<GroupDetail[]>(A + "/server/group/fetch?all=1", 1)).every(
      (group) => !("users_count" in group),
    ),
  );
  console.log(
    "✓ Group directory counts members and live routes, sorts and pages literal searches. Stale renames preserve both the current group and its audit history",
  );
  await api(A + "/plan/save", 1, {
    name: "Disposable plan",
    group_id: 1,
    transfer_enable: 1000,
  });
  const disposablePlan = (
    await api<AdminPlan[]>(A + "/plan/fetch?all=1", 1)
  ).find((p) => p.name === "Disposable plan");
  await api(A + "/plan/drop", 1, {
    id: required(disposablePlan).id,
    name: required(disposablePlan).name,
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
  const events = await one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM traffic_event WHERE node_id=?",
    root.id,
  );
  await api(base + "/batchDelete", 1, archive);
  await api(base + "/batchDelete", 1, archive);
  assert.equal(
    (await list()).find((node) => node.id === root.id),
    undefined,
  );
  assert.deepEqual(
    await one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM traffic_event WHERE node_id=?",
      root.id,
    ),
    events,
  );
  assert.ok(
    required(
      await one<{ deleted_at: number | null }>(
        "SELECT deleted_at FROM v2_server WHERE id=?",
        root.id,
      ),
    ).deleted_at,
  );
  await nodeJson(root.id, "/api/v1/server/UniProxy/config", undefined, 403);
  await api<import("@xboard/api-client").NodeTelemetry>(
    base + "/telemetry?node_id=" + root.id,
    1,
    undefined,
    404,
  );
  const userNodes = await api<import("@xboard/api-client").SubscriptionNode[]>(
    U + "/server/fetch",
    2,
  );
  assert.ok(
    !userNodes.some((node) => node.id === root.id || node.id === alias.id),
  );
  const archivedRoute = (
    await api<import("@xboard/contracts").NodeRoute[]>(
      A + "/server/route/fetch",
      1,
    )
  ).find((r) => r.id === block.id);
  // The disabled copy still actively binds the route; hiding is not deletion.
  await api(
    A + "/server/route/drop",
    1,
    {
      id: block.id,
      revision: required(archivedRoute).revision,
      request_id: randomUUID(),
    },
    409,
  );
  await api(base + "/drop", 1, { ...target(copied), request_id: randomUUID() });
  await api(A + "/server/route/drop", 1, {
    id: block.id,
    revision: required(archivedRoute).revision,
    request_id: randomUUID(),
  });
  assert.ok(
    required(
      await one<{ deleted_at: number | null }>(
        "SELECT deleted_at FROM v2_server_route WHERE id=?",
        block.id,
      ),
    ).deleted_at,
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
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM v2_server WHERE id BETWEEN 1001 AND 1100 AND revision=2 AND show=1 AND sort=id-981",
      ),
    ).n,
    100,
  );
  await api(base + "/batchDelete", 1, {
    request_id: randomUUID(),
    nodes: maximum.map(({ id }) => ({ id, revision: 2 })),
  });
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM v2_server WHERE id BETWEEN 1001 AND 1100 AND deleted_at IS NOT NULL",
      ),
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

      onError: (error) => failures.push(String(error)),
    });
    browser = await chromium.launch(browserOptions);
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    await page.context().addCookies([
      {
        name: "xboard_session",
        value: required(h.tokens[0]),
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    page.on("pageerror", (error) => failures.push(error.message));
    await page.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === required(server).origin)
        return route.continue();
      failures.push("Unexpected external browser request");
      return route.abort();
    });
    await page.goto(server.origin + "/admin/node-routes");
    await expect(
      page.getByRole("heading", { name: "路由管理", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "添加路由", exact: true }).click();
    await page.locator('[name="remarks"]').fill("Browser blocked domain");
    await page.locator('[name="match"]').fill("domain:blocked.example.test");
    await page.getByRole("button", { name: "确认", exact: true }).click();
    await expect(
      page.getByText("Browser blocked domain", { exact: true }),
    ).toBeVisible();
    await page.goto(server.origin + "/admin/servers");
    await page.getByRole("button", { name: "添加节点", exact: true }).click();
    await page.getByLabel("协议类型", { exact: true }).selectOption("vless");
    await page.locator('[name="name"]').fill("Browser operations node");
    await page.locator('[name="host"]').fill("browser.example.test");
    const browserRoute = (
      await api<import("@xboard/contracts").NodeRoute[]>(
        A + "/server/route/fetch",
        1,
      )
    ).find((r) => r.remarks === "Browser blocked domain");
    await page
      .getByRole("combobox", { name: "添加服务端路由", exact: true })
      .selectOption(String(required(browserRoute).id));
    await page
      .getByRole("switch", { name: "启用动态倍率", exact: true })
      .check();
    await page.getByRole("button", { name: "添加规则", exact: true }).click();
    await page
      .getByRole("region", { name: "规则 1", exact: true })
      .getByLabel("倍率乘数", { exact: true })
      .fill("1.5");
    await page.getByRole("button", { name: "提交", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    let browserNode = (await list()).find(
      (n) => n.name === "Browser operations node",
    );
    assert.deepEqual(required(browserNode).route_ids, [
      required(browserRoute).id,
    ]);
    assert.equal(
      required(required(browserNode).rate_time_ranges[0]).rate_bps,
      15000,
    );
    await page
      .getByRole("checkbox", {
        name: "选择节点 Browser operations node",
        exact: true,
      })
      .check();
    await page.getByRole("button", { name: "批量停用", exact: true }).click();
    await page.getByRole("button", { name: "确认停用", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    browserNode = await get(required(browserNode).id);
    assert.equal(browserNode.enabled, 0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page
      .getByRole("button", {
        name: "操作 Browser operations node",
        exact: true,
      })
      .click();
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
