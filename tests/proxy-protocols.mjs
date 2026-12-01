import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { A, U, harness } from "./harness.mjs";

const h = await harness(4),
  base = A + "/server/manage";
const list = () => h.api(base + "/getNodes?all=1", 1);
const get = async (id) => (await list()).find((n) => n.id === id);
const input = (type, settings = {}, suffix = "") => ({
  name: `${type} ${suffix}`.trim(),
  type,
  host: "proxy.example.test",
  port: 443,
  server_port: 8443,
  group_ids: [1],
  protocol_settings: settings,
});
const update = (n, settings, expected = 200) =>
  h.api(
    base + "/save",
    1,
    {
      ...n,
      show: !!n.show,
      enabled: !!n.enabled,
      rate_time_enable: !!n.rate_time_enable,
      request_id: randomUUID(),
      protocol_settings: settings,
    },
    expected,
  );
try {
  await h.grant(2);
  await h.grant(3, { group_id: 2 });
  const { token, uuid } = await h.one(
    "SELECT token,uuid FROM v2_user WHERE id=2",
  );
  const sub = (n, flag, headers = {}) =>
    h.mf.dispatchFetch(
      `https://api.test/api/v1/client/subscribe?token=${token}&flag=${flag}&types=${n.type}&filter=${encodeURIComponent(n.name)}`,
      { headers },
    );
  const config = (n, version, headers = {}) =>
    h.mf.dispatchFetch(
      `https://api.test${version}/config?node_id=${n.id}&node_type=${n.type}&token=${h.nodeToken}`,
      { headers },
    );
  const definitions = [
    input("socks", {}, "plain"),
    input(
      "socks",
      { tls: { enabled: true, server_name: "proxy.example.test" } },
      "TLS",
    ),
    input("http", {}, "plain"),
    input(
      "http",
      { tls: { enabled: true, server_name: "proxy.example.test" } },
      "TLS",
    ),
    input(
      "mieru",
      { mieru: { transport: "TCP", traffic_pattern: "CAE=" } },
      "TCP",
    ),
    input(
      "mieru",
      { mieru: { transport: "UDP", traffic_pattern: "CAE=" } },
      "UDP",
    ),
  ];
  const created = [];
  for (const draft of definitions) {
    await h.api(base + "/save", 2, draft, 403);
    await h.api(base + "/save", 1, draft);
    const node = (await list()).find((n) => n.name === draft.name);
    created.push(node);
    let cfg;
    for (const version of ["/api/v1/server/UniProxy", "/api/v2/server"]) {
      const response = await config(node, version);
      assert.equal(response.status, 200);
      const data = await response.json();
      if (cfg) assert.deepEqual(data, cfg);
      cfg = data;
      assert.equal(data.protocol, draft.type);
      assert.equal(data.server_port, 8443);
      assert.equal(data.tls, draft.protocol_settings.tls?.enabled ? 1 : 0);
      assert.equal(data.base_config.push_interval, 120);
      assert.equal(data.base_config.pull_interval, 120);
      if (draft.type === "mieru") {
        assert.equal(data.transport, draft.protocol_settings.mieru.transport);
        assert.equal(data.traffic_pattern, "CAE=");
      }
      const cached = await config(node, version, {
        "if-none-match": response.headers.get("etag"),
      });
      assert.equal(cached.status, 304);
      const users = await h.mf.dispatchFetch(
        `https://api.test${version}/user?node_id=${node.id}&token=${h.nodeToken}`,
      );
      assert.equal(users.status, 200);
      const records = (await users.json()).users;
      assert.equal(records.find((u) => u.id === 2).uuid, uuid);
      assert.ok(!records.some((u) => u.id === 3));
    }
    const publicNode = (await h.api(U + "/server/fetch", 2)).find(
      (n) => n.id === node.id,
    );
    assert.equal(publicNode.protocol, node.type);
    assert.equal(publicNode.protocol_settings, undefined);
    if (node.type === "mieru")
      assert.deepEqual(publicNode.mieru, draft.protocol_settings.mieru);
    assert.equal((await h.api(U + "/server/fetch", 3)).length, 0);
    const clash = await sub(node, "clash");
    assert.equal(clash.status, 200, await clash.clone().text());
    const proxy = (await clash.json()).proxies[0];
    assert.equal(proxy.type, node.type === "socks" ? "socks5" : node.type);
    assert.equal(proxy.username, uuid);
    assert.equal(proxy.password, uuid);
    if (node.type === "mieru") {
      assert.equal(proxy.transport, draft.protocol_settings.mieru.transport);
      assert.equal(proxy["traffic-pattern"], "CAE=");
      assert.equal(proxy.udp, true);
    }
    const sing = await sub(node, "sing_box");
    assert.equal(
      sing.status,
      node.type === "mieru" ||
        (node.type === "socks" && node.protocol_settings.tls.enabled)
        ? 422
        : 200,
    );
    if (sing.status === 200) {
      const outbound = (await sing.json()).outbounds.find(
        (n) => n.type === node.type,
      );
      assert.equal(outbound.username, uuid);
      assert.equal(outbound.password, uuid);
      if (node.protocol_settings.tls.enabled)
        assert.equal(outbound.tls.server_name, "proxy.example.test");
    }
    const uri = await sub(node, "base64");
    assert.equal(
      uri.status,
      node.type === "mieru" ||
        (node.type === "socks" && node.protocol_settings.tls.enabled)
        ? 422
        : 200,
    );
    if (uri.status === 200) {
      const url = new URL(
        Buffer.from(await uri.text(), "base64")
          .toString()
          .trim(),
      );
      assert.equal(url.protocol, node.type + ":");
      assert.equal(
        Buffer.from(decodeURIComponent(url.username), "base64").toString(),
        `${uuid}:${uuid}`,
      );
      if (node.protocol_settings.tls.enabled) {
        assert.equal(url.searchParams.get("security"), "tls");
        assert.equal(url.searchParams.get("sni"), "proxy.example.test");
        assert.equal(url.searchParams.get("allowInsecure"), "0");
      }
    }
    for (const flag of ["surge", "quantumult_x", "stash"])
      assert.equal(
        (await sub(node, flag)).status,
        node.type === "mieru" ? 422 : 200,
        flag,
      );
    for (const flag of ["loon", "surfboard"])
      assert.equal((await sub(node, flag)).status, 422, flag);
    assert.equal(
      (await sub(node, "shadowrocket")).status,
      node.type === "socks" && !node.protocol_settings.tls.enabled ? 200 : 422,
    );
  }
  console.log(
    "✓ SOCKS/HTTP/Mieru admin CRUD, native V1/V2 config/user/ETag, 120s defaults, group isolation and all nine subscription format capabilities",
  );

  const snap = async () => ({
    nodes: (await h.db.prepare("SELECT * FROM v2_server ORDER BY id").all())
      .results,
    revisions: (
      await h.db.prepare("SELECT * FROM revisions ORDER BY key").all()
    ).results,
    audit: (await h.one("SELECT count(*) AS n FROM audit_log")).n,
    receipts: (await h.one("SELECT count(*) AS n FROM node_admin_operation")).n,
  });
  const before = await snap();
  const bad = [
    ["socks", { tls: { enabled: true, fingerprint: "chrome" } }],
    ["http", { tls: { enabled: true, alpn: ["http/1.1"] } }],
    ["http", { tls: { enabled: true, server_name: "bad.example\n" } }],
    ["http", { tls: { enabled: false, server_name: "proxy.example.test" } }],
    ["socks", { tls: { enabled: false, insecure: true } }],
    ["mieru", { tls: { enabled: true } }],
    ["mieru", { mieru: { transport: "quic" } }],
    ["mieru", { mieru: { traffic_pattern: "***" } }],
    ["mieru", { mieru: { traffic_pattern: "CAE=\n" } }],
    ["mieru", { mieru: { traffic_pattern: "GgIIZQ==" } }],
    ["mieru", { mieru: { traffic_pattern: "CAE=", unknown: 1 } }],
    ["http", { mieru: { transport: "UDP" } }],
    ["socks", { flow: "xtls-rprx-vision" }],
    ...["socks", "http", "mieru"].flatMap((type) => [
      [type, { transport: { kind: "ws" } }],
      [type, { transport: { kind: "tcp", path: "/silently-dropped" } }],
      [type, { transport: { host: "front.example.test" } }],
    ]),
  ];
  for (const [type, settings] of bad)
    await h.api(base + "/save", 1, input(type, settings, "invalid"), 422);
  assert.deepEqual(
    await snap(),
    before,
    "Rejected fields cannot mutate nodes, revisions, receipts or audit",
  );
  console.log(
    "✓ malformed pattern, TLS/transport collisions and cross-protocol settings reject before any D1 writes",
  );

  const mieru = created.find((n) => n.type === "mieru");
  const cached = await sub(mieru, "clash"),
    oldETag = cached.headers.get("etag");
  await cached.text();
  await update(mieru, {
    ...mieru.protocol_settings,
    mieru: { transport: "UDP", traffic_pattern: "CAI=" },
  });
  const changed = await sub(mieru, "clash", { "if-none-match": oldETag });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get("etag"), oldETag);
  const changedNode = (await changed.json()).proxies[0];
  assert.equal(changedNode.transport, "UDP");
  assert.equal(changedNode["traffic-pattern"], "CAI=");
  const socksTLS = created.find(
    (n) => n.type === "socks" && n.protocol_settings.tls.enabled,
  );
  await update(socksTLS, {
    ...socksTLS.protocol_settings,
    tls: {
      ...socksTLS.protocol_settings.tls,
      server_name: "other.example.test",
    },
  });
  assert.equal(
    (await sub(socksTLS, "clash")).status,
    422,
    "SOCKS over TLS cannot silently ignore an independent SNI",
  );
  assert.equal((await sub(socksTLS, "surge")).status, 200);

  let sumU = 0,
    sumD = 0;
  for (const node of created) {
    const reportId = randomUUID(),
      data = {
        traffic: { 2: [11, 17], 3: [500, 500] },
        alive: { 2: ["192.0.2.4"] },
        online: { 2: 1 },
      };
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await h.mf.dispatchFetch(
        `https://api.test/api/v2/server/report?node_id=${node.id}&node_type=${node.type}&token=${h.nodeToken}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-report-id": reportId,
          },
          body: JSON.stringify(data),
        },
      );
      assert.equal(response.status, 200, await response.text());
    }
    sumU += 11;
    sumD += 17;
    const current = await get(node.id);
    assert.equal(current.u, 11);
    assert.equal(current.d, 17);
  }
  assert.deepEqual(await h.one("SELECT u,d FROM v2_user WHERE id=2"), {
    u: sumU,
    d: sumD,
  });
  assert.deepEqual(await h.one("SELECT u,d FROM v2_user WHERE id=3"), {
    u: 0,
    d: 0,
  });
  await h.run("UPDATE v2_user SET banned=1 WHERE id=2");
  assert.equal((await sub(mieru, "clash")).status, 403);
  assert.deepEqual(
    (await h.db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  console.log(
    "✓ cache/ETag revisions preserve Mieru changes, TLS capability changes filter, every new protocol reports exactly once and revoked users lose cached access",
  );
} finally {
  await h.dispose();
}
