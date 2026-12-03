import { readJson } from "./protocol-fixtures.ts";
import type {
  ClashDocument,
  SingDocument,
  NodeConfiguration,
  NodeUser,
} from "./protocol-fixtures.ts";
import type { SubscriptionNode } from "../packages/contracts/src/index.ts";
import { required } from "./test-types.ts";
import type {
  AdminNode,
  RawSettings,
  UserCredential,
} from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { A, U, harness, nodeEditInput } from "./harness.ts";

const h = await harness(4),
  base = A + "/server/manage";
const list = () => h.api<AdminNode[]>(base + "/getNodes?all=1", 1);
const get = async (id: number) =>
  required((await list()).find((n) => n.id === id));
const input = (
  type: string,
  settings: { tls?: { enabled?: boolean; server_name?: string } } = {},
  suffix = "",
) => ({
  name: `${type} ${suffix}`.trim(),
  type,
  host: "proxy.example.test",
  port: 443,
  server_port: 8443,
  group_ids: [1],
  protocol_settings: settings,
});
const update = (n: AdminNode, settings: RawSettings, expected = 200) =>
  h.api(
    base + "/save",
    1,
    {
      ...nodeEditInput(n),
      request_id: randomUUID(),
      protocol_settings: settings,
    },
    expected,
  );
try {
  await h.grant(2);
  await h.grant(3, { group_id: 2 });
  const { token, uuid } = required(
    await h.one<UserCredential>("SELECT token,uuid FROM v2_user WHERE id=2"),
  );
  const sub = (n: AdminNode, flag: string, headers = {}) =>
    h.mf.dispatchFetch(
      `https://api.test/api/v1/client/subscribe?token=${token}&flag=${flag}&types=${n.type}&filter=${encodeURIComponent(n.name)}`,
      { headers },
    );
  const config = (n: AdminNode, version: string, headers = {}) =>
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
  ];
  const created = [];
  for (const draft of definitions) {
    await h.api(base + "/save", 2, draft, 403);
    await h.api(base + "/save", 1, draft);
    const node = required((await list()).find((n) => n.name === draft.name));
    created.push(node);
    let cfg;
    for (const version of ["/api/v1/server/UniProxy", "/api/v2/server"]) {
      const response = await config(node, version);
      assert.equal(response.status, 200);
      const data = await readJson<NodeConfiguration>(response);
      if (cfg) assert.deepEqual(data, cfg);
      cfg = data;
      assert.equal(data.protocol, draft.type);
      assert.equal(data.server_port, 8443);
      assert.equal(data.tls, draft.protocol_settings.tls?.enabled ? 1 : 0);
      assert.equal(data.base_config.push_interval, 120);
      assert.equal(data.base_config.pull_interval, 120);
      const cached = await config(node, version, {
        "if-none-match": response.headers.get("etag"),
      });
      assert.equal(cached.status, 304);
      const users = await h.mf.dispatchFetch(
        `https://api.test${version}/user?node_id=${node.id}&token=${h.nodeToken}`,
      );
      assert.equal(users.status, 200);
      const records = (await readJson<{ users: NodeUser[] }>(users)).users;
      assert.equal(required(records.find((u) => u.id === 2)).uuid, uuid);
      assert.ok(!records.some((u) => u.id === 3));
    }
    const publicNode = (
      await h.api<SubscriptionNode[]>(U + "/server/fetch", 2)
    ).find((n) => n.id === node.id);
    assert.equal(required(publicNode).protocol, node.type);
    assert.equal(
      Object.hasOwn(required(publicNode), "protocol_settings"),
      false,
    );
    assert.equal(
      (await h.api<SubscriptionNode[]>(U + "/server/fetch", 3)).length,
      0,
    );
    const clash = await sub(node, "clash");
    assert.equal(clash.status, 200, await clash.clone().text());
    const proxy = (await readJson<ClashDocument>(clash)).proxies[0];
    assert.equal(
      required(proxy).type,
      node.type === "socks" ? "socks5" : "http",
    );
    if (node.type === "http")
      assert.equal(Object.hasOwn(required(proxy), "udp"), false);
    assert.equal(required(proxy).username, uuid);
    assert.equal(required(proxy).password, uuid);
    const sing = await sub(node, "sing_box");
    assert.equal(
      sing.status,
      node.type === "socks" && node.protocol_settings.tls.enabled ? 422 : 200,
    );
    if (sing.status === 200) {
      const outbound = (await readJson<SingDocument>(sing)).outbounds.find(
        (n) => n.type === node.type,
      );
      assert.equal(required(outbound).username, uuid);
      assert.equal(required(outbound).password, uuid);
      if (node.protocol_settings.tls.enabled)
        assert.equal(
          required(required(outbound).tls).server_name,
          "proxy.example.test",
        );
    }
    const uri = await sub(node, "base64");
    assert.equal(
      uri.status,
      node.type === "socks" && node.protocol_settings.tls.enabled ? 422 : 200,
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
      assert.equal((await sub(node, flag)).status, 200, flag);
    for (const flag of ["loon", "surfboard"])
      assert.equal((await sub(node, flag)).status, 422, flag);
    assert.equal(
      (await sub(node, "shadowrocket")).status,
      node.type === "socks" && !node.protocol_settings.tls.enabled ? 200 : 422,
    );
  }
  console.log(
    "✓ SOCKS5/HTTP/HTTPS admin CRUD, native V1/V2 config/user/ETag, 120s defaults, group isolation and all nine subscription format capabilities",
  );

  const snap = async () => ({
    nodes: (await h.db.prepare("SELECT * FROM v2_server ORDER BY id").all())
      .results,
    revisions: (
      await h.db.prepare("SELECT * FROM revisions ORDER BY key").all()
    ).results,
    audit: required(
      await h.one<{ n: number }>("SELECT count(*) AS n FROM audit_log"),
    ).n,
    receipts: required(
      await h.one<{ n: number }>(
        "SELECT count(*) AS n FROM node_admin_operation",
      ),
    ).n,
  });
  const before = await snap();
  const bad: [string, RawSettings][] = [
    ...["mieru"].map((type): [string, RawSettings] => [type, {}]),
    ...[
      { tls: { enabled: true, fingerprint: "chrome" } },
      { tls: { enabled: true, alpn: ["h2"] } },
      { tls: { enabled: true, server_name: "bad.example\n" } },
      { tls: { enabled: false, server_name: "proxy.example.test" } },
      { tls: { enabled: false, insecure: true } },
      { flow: "xtls-rprx-vision" },
      { transport: { kind: "ws" } },
      { transport: { kind: "tcp", path: "/silently-dropped" } },
      { transport: { host: "front.example.test" } },
      { tuic: { congestion_control: "cubic" } },
      { mieru: {} },
    ].flatMap((settings) =>
      ["socks", "http"].map((type): [string, RawSettings] => [type, settings]),
    ),
  ];
  for (const [type, settings] of bad)
    await h.api(base + "/save", 1, input(type, settings, "invalid"), 422);
  assert.deepEqual(
    await snap(),
    before,
    "Rejected fields cannot mutate nodes, revisions, receipts or audit",
  );
  console.log(
    "✓ removed protocols, TLS/transport collisions and cross-protocol settings reject before any D1 writes",
  );

  const plain = created[0];
  const cached = await sub(required(plain), "clash"),
    oldETag = cached.headers.get("etag");
  await cached.text();
  await update(required(plain), {
    ...required(plain).protocol_settings,
    tls: {
      ...required(plain).protocol_settings.tls,
      enabled: true,
      server_name: required(plain).host,
    },
  });
  const changed = await sub(required(plain), "clash", {
    "if-none-match": oldETag,
  });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get("etag"), oldETag);
  assert.equal(
    required((await readJson<ClashDocument>(changed)).proxies[0]).tls,
    true,
  );
  assert.equal((await sub(required(plain), "sing_box")).status, 422);
  const socksTLS = created.find(
    (n) => n.type === "socks" && n.protocol_settings.tls.enabled,
  );
  await update(required(socksTLS), {
    ...required(socksTLS).protocol_settings,
    tls: {
      ...required(socksTLS).protocol_settings.tls,
      server_name: "other.example.test",
    },
  });
  assert.equal(
    (await sub(required(socksTLS), "clash")).status,
    422,
    "SOCKS over TLS cannot silently ignore an independent SNI",
  );
  assert.equal((await sub(required(socksTLS), "surge")).status, 200);

  const https = created.find(
    (n) => n.type === "http" && n.protocol_settings.tls.enabled,
  );
  await update(required(https), {
    ...required(https).protocol_settings,
    tls: {
      ...required(https).protocol_settings.tls,
      server_name: "certificate.example.test",
    },
  });
  const httpsClash = await sub(required(https), "clash");
  assert.equal(httpsClash.status, 200);
  assert.equal(
    required((await readJson<ClashDocument>(httpsClash)).proxies[0]).sni,
    "certificate.example.test",
  );
  const httpsSing = await sub(required(https), "sing_box");
  assert.equal(httpsSing.status, 200);
  assert.equal(
    required(
      required(
        (await readJson<SingDocument>(httpsSing)).outbounds.find(
          (n) => n.type === "http",
        ),
      ).tls,
    ).server_name,
    "certificate.example.test",
  );
  assert.equal(
    (await sub(required(https), "stash")).status,
    422,
    "Stash cannot preserve independent HTTPS SNI",
  );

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
  assert.deepEqual(
    required(await h.one<UserCredential>("SELECT u,d FROM v2_user WHERE id=2")),
    {
      u: sumU,
      d: sumD,
    },
  );
  assert.deepEqual(
    required(await h.one<UserCredential>("SELECT u,d FROM v2_user WHERE id=3")),
    {
      u: 0,
      d: 0,
    },
  );
  await h.run("UPDATE v2_user SET banned=1 WHERE id=2");
  assert.equal((await sub(required(plain), "clash")).status, 403);
  assert.deepEqual(
    (await h.db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  console.log(
    "✓ cache/ETag revisions preserve TLS changes, TLS capability changes filter, each native proxy node reports exactly once and revoked users lose cached access",
  );
} finally {
  await h.dispose();
}
