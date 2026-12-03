import { required } from "./test-types.ts";
import type {
  AdminUser,
  AdminPlan,
  SubscribeInfo,
  AdminConfig,
  SiteConfig,
} from "@xboard/api-client";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness, A, U } from "./harness.ts";
const h = await harness();
const { api, request, run, one, mf, nodeToken } = h;
try {
  await api<import("@xboard/api-client").UserProfile>(
    U + "/info",
    0,
    undefined,
    401,
  );
  await api<{ data: AdminUser[]; total: number }>(
    A + "/user/fetch",
    2,
    undefined,
    403,
  );
  const info = await api<import("@xboard/api-client").UserProfile>(U + "/info");
  for (const field of [
    "password",
    "token",
    "balance",
    "commission_balance",
    "invite_user_id",
    "payment_hold",
    "upgrade_order_id",
  ] as const)
    assert.equal(Object.hasOwn(info, field), false);
  const preflight = await mf.dispatchFetch("https://api.test" + U + "/info", {
    method: "OPTIONS",
    headers: {
      origin: "https://api.test",
      "access-control-request-method": "GET",
    },
  });
  assert.equal(
    preflight.headers.get("access-control-allow-origin"),
    "https://api.test",
  );
  const untrusted = await request(U + "/info", 2, undefined, {
    origin: "https://evil.test",
  });
  assert.notEqual(
    untrusted.headers.get("access-control-allow-origin"),
    "https://evil.test",
  );
  await h.grant(2);
  assert.deepEqual(
    (await api<AdminPlan[]>(U + "/plan/fetch")).map((p) => p.id),
    [1],
  );
  assert.deepEqual(await api<AdminPlan[]>(U + "/plan/fetch", 3), []);
  await api<AdminPlan[]>(U + "/plan/fetch?id=2", 2, undefined, 404);
  await run(
    "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids,rate_bps) VALUES(1,'First','vmess','node.example.test',443,443,'[1]',15000),(2,'Other','vmess','other.example.test',443,443,'[2]',10000)",
  );
  const subscription = (await api<SubscribeInfo>(U + "/getSubscribe"))
    .subscribe_url;
  const subscriptionUrl = new URL(subscription);
  subscriptionUrl.searchParams.set("flag", "clash");
  const subPath = subscriptionUrl.pathname + subscriptionUrl.search;
  const response = await request(subPath, 0);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(
    ((await response.json()) as { proxies: unknown[] }).proxies.length,
    1,
  );
  assert.equal(
    (
      await request(subPath, 0, undefined, {
        "if-none-match": required(response.headers.get("etag")),
      })
    ).status,
    304,
  );
  const node = (
    action: string,
    data?: unknown,
    headers: Record<string, string> = {},
  ) =>
    request(
      "/api/v1/server/UniProxy/" + action + "?node_id=1&token=" + nodeToken,
      0,
      data,
      headers,
    );
  const users = (
    (await (await node("user")).json()) as { users: { id: number }[] }
  ).users;
  assert.deepEqual(
    users.map((u) => u.id),
    [2],
  );
  const batch = randomUUID();
  for (let i = 0; i < 2; i++)
    assert.equal(
      (
        await node(
          "push",
          { 2: [101, 201], 3: [200, 300] },
          { "x-report-id": batch },
        )
      ).status,
      200,
    );
  const usage = await one<{ u: number; d: number }>(
    "SELECT u,d FROM v2_user WHERE id=2",
  );
  assert.deepEqual(usage, { u: 152, d: 302 });
  assert.deepEqual(
    await one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=3"),
    {
      u: 0,
      d: 0,
    },
  );
  assert.equal(
    (await node("push", { 2: [102, 201] }, { "x-report-id": batch })).status,
    409,
  );
  await run("UPDATE v2_user SET u=transfer_enable WHERE id=2");
  assert.notEqual(
    (await request(subPath, 0)).status,
    200,
    "Cached content must recheck current quota",
  );
  await api(A + "/user/resetTraffic", 1, {
    id: 2,
    request_id: randomUUID(),
    reason: "Restore assigned traffic allowance",
  });
  assert.equal((await request(subPath, 0)).status, 200);
  const config = await api<AdminConfig>(A + "/config/fetch", 1);
  await api(A + "/config/save", 1, { ...config, site_name: "Updated site" });
  assert.equal(
    (await api<SiteConfig>("/api/v1/guest/comm/config", 0)).site_name,
    "Updated site",
  );
  assert.deepEqual(
    (await h.db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  console.log(
    "✓ Worker auth/CORS, private profiles, assigned-only plans, subscription cache guards, node isolation and traffic deduplication",
  );
} finally {
  await h.dispose();
}
