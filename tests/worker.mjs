import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness, A, U } from "./harness.mjs";
const h = await harness();
const { api, request, run, one, mf, nodeToken } = h;
try {
  await api(U + "/info", 0, undefined, 401);
  await api(A + "/user/fetch", 2, undefined, 403);
  const info = await api(U + "/info");
  for (const field of [
    "password",
    "token",
    "balance",
    "commission_balance",
    "invite_user_id",
    "payment_hold",
    "upgrade_order_id",
  ])
    assert.equal(info[field], undefined);
  const preflight = await mf.dispatchFetch("https://api.test" + U + "/info", {
    method: "OPTIONS",
    headers: {
      origin: "https://panel.test",
      "access-control-request-method": "GET",
    },
  });
  assert.equal(
    preflight.headers.get("access-control-allow-origin"),
    "https://panel.test",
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
    (await api(U + "/plan/fetch")).map((p) => p.id),
    [1],
  );
  assert.deepEqual(await api(U + "/plan/fetch", 3), []);
  await api(U + "/plan/fetch?id=2", 2, undefined, 404);
  await run(
    "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids,rate_bps) VALUES(1,'First','vmess','node.example.test',443,443,'[1]',15000),(2,'Other','vmess','other.example.test',443,443,'[2]',10000)",
  );
  const subscription = (await api(U + "/getSubscribe")).subscribe_url;
  const subscriptionUrl = new URL(subscription);
  subscriptionUrl.searchParams.set("flag", "clash");
  const subPath = subscriptionUrl.pathname + subscriptionUrl.search;
  const response = await request(subPath, 0);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal((await response.json()).proxies.length, 1);
  assert.equal(
    (
      await request(subPath, 0, undefined, {
        "if-none-match": response.headers.get("etag"),
      })
    ).status,
    304,
  );
  const node = (action, data, headers = {}) =>
    request(
      "/api/v1/server/UniProxy/" + action + "?node_id=1&token=" + nodeToken,
      0,
      data,
      headers,
    );
  const users = (await (await node("user")).json()).users;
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
  const usage = await one("SELECT u,d FROM v2_user WHERE id=2");
  assert.deepEqual(usage, { u: 152, d: 302 });
  assert.deepEqual(await one("SELECT u,d FROM v2_user WHERE id=3"), {
    u: 0,
    d: 0,
  });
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
  const { mail_available: _, ...config } = await api(A + "/config/fetch", 1);
  await api(A + "/config/save", 1, { ...config, site_name: "Updated site" });
  assert.equal(
    (await api("/api/v1/guest/comm/config", 0)).site_name,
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
