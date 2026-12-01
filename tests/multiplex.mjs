import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { A, U, harness } from "./harness.mjs";

const h = await harness(4),
  path = A + "/server/manage";
const list = () => h.api(path + "/getNodes?all=1", 1);
const regular = {
  enabled: true,
  protocol: "smux",
  max_connections: 4,
  min_streams: 8,
  padding: true,
};
const brutal = {
  enabled: true,
  protocol: "yamux",
  padding: true,
  brutal: { enabled: true, up_mbps: 20, down_mbps: 80 },
};
const create = async (name, type, multiplex, extra = {}) => {
  await h.api(path + "/save", 1, {
    name,
    type,
    host: "node.example.test",
    port: 443,
    server_port: 8443,
    group_ids: [1],
    protocol_settings: { tls: { enabled: true }, multiplex },
    ...extra,
  });
  return (await list()).find((n) => n.name === name);
};
const update = async (id, multiplex, expected = 200) => {
  const n = (await list()).find((n) => n.id === id);
  return h.api(
    path + "/save",
    1,
    {
      ...n,
      show: !!n.show,
      enabled: !!n.enabled,
      rate_time_enable: !!n.rate_time_enable,
      request_id: randomUUID(),
      protocol_settings: { ...n.protocol_settings, multiplex },
    },
    expected,
  );
};
const nodeRequest = (id, version, endpoint = "config", headers = {}) =>
  h.mf.dispatchFetch(
    `https://api.test/api/${version === 1 ? "v1/server/UniProxy" : "v2/server"}/${endpoint}?node_id=${id}`,
    { headers: { authorization: "Bearer " + h.nodeToken, ...headers } },
  );
try {
  await h.grant(2);
  await h.grant(3, { group_id: 2 });
  await h.grant(4);
  const users = await Promise.all(
    [2, 3, 4].map((id) => h.one("SELECT * FROM v2_user WHERE id=?", id)),
  );
  const subscribe = (uid, flag, headers = {}) =>
    h.mf.dispatchFetch(
      `https://api.test/api/v1/client/subscribe?token=${users.find((u) => u.id === uid).token}&flag=${flag}`,
      { headers },
    );
  const root = await create("Multiplex root", "vmess", regular);
  const alias = await create("Multiplex alias", "vmess", regular, {
    parent_id: root.id,
    parent_revision: root.revision,
    host: "alias.example.test",
  });
  const vless = await create("Brutal VLESS", "vless", brutal);
  const trojan = await create("Multiplex Trojan", "trojan", {
    enabled: true,
    protocol: "h2mux",
    max_streams: 16,
  });
  const foreign = await create("Other group", "vless", {}, { group_ids: [2] });
  assert.deepEqual(
    alias.protocol_settings.multiplex,
    root.protocol_settings.multiplex,
  );
  const publicNodes = await h.api(U + "/server/fetch", 2);
  assert.deepEqual(
    publicNodes.map((n) => n.id),
    [root.id, alias.id, vless.id, trojan.id],
  );
  assert.deepEqual(
    publicNodes.find((n) => n.id === vless.id).multiplex.brutal,
    { enabled: true, up_mbps: 20, down_mbps: 80 },
  );
  for (const n of publicNodes) {
    assert.equal(n.server_port, undefined);
    assert.equal(n.reality_private_key, undefined);
  }
  assert.deepEqual(
    (await h.api(U + "/server/fetch", 3)).map((n) => n.id),
    [foreign.id],
  );

  for (const n of [root, vless, trojan]) {
    const a = await nodeRequest(n.id, 1),
      b = await nodeRequest(n.id, 2);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    const first = await a.json();
    assert.deepEqual(first, await b.json());
    assert.equal(first.server_port, 8443);
    assert.deepEqual(first.multiplex, {
      ...n.protocol_settings.multiplex,
      brutal: {
        ...n.protocol_settings.multiplex.brutal,
        up_mbps: n.protocol_settings.multiplex.brutal.down_mbps,
        down_mbps: n.protocol_settings.multiplex.brutal.up_mbps,
      },
    });
    const authorized = await nodeRequest(n.id, 2, "user");
    assert.equal(authorized.status, 200);
    assert.deepEqual(
      (await authorized.json()).users.map((u) => u.id),
      [2, 4],
    );
    const cached = await nodeRequest(n.id, 2, "config", {
      "if-none-match": a.headers.get("etag"),
    });
    assert.equal(cached.status, 304);
  }
  assert.equal((await nodeRequest(alias.id, 1)).status, 403);
  assert.equal((await nodeRequest(alias.id, 2)).status, 403);
  assert.equal(
    (
      await nodeRequest(root.id, 2, "config", {
        authorization: "Bearer wrong-token",
      })
    ).status,
    403,
  );

  const first = await subscribe(2, "sing-box");
  assert.equal(first.status, 200);
  const oldEtag = first.headers.get("etag");
  assert.ok(oldEtag);
  const outbounds = (await first.json()).outbounds.filter((n) =>
    ["vmess", "vless", "trojan"].includes(n.type),
  );
  assert.equal(outbounds.length, 4);
  assert.deepEqual(outbounds.find((n) => n.type === "vless").multiplex.brutal, {
    enabled: true,
    up_mbps: 20,
    down_mbps: 80,
  });
  for (const n of outbounds)
    assert.equal(n[n.type === "trojan" ? "password" : "uuid"], users[0].uuid);
  assert.equal(
    outbounds.find((n) => n.tag === `${alias.name} (${alias.id})`).server,
    "alias.example.test",
  );
  assert.equal(
    (await subscribe(2, "sing-box", { "if-none-match": oldEtag })).status,
    304,
  );
  const sameGroup = await subscribe(4, "sing-box", {
    "if-none-match": oldEtag,
  });
  assert.equal(sameGroup.status, 200);
  assert.notEqual(sameGroup.headers.get("etag"), oldEtag);
  for (const n of (await sameGroup.json()).outbounds.filter((n) =>
    ["vmess", "vless", "trojan"].includes(n.type),
  ))
    assert.equal(n[n.type === "trojan" ? "password" : "uuid"], users[2].uuid);
  const anotherGroup = await subscribe(3, "sing-box");
  assert.equal(anotherGroup.status, 200);
  const otherNodes = (await anotherGroup.json()).outbounds.filter(
    (n) => n.type === "vless",
  );
  assert.equal(otherNodes.length, 1);
  assert.equal(otherNodes[0].tag, `${foreign.name} (${foreign.id})`);
  assert.equal(otherNodes[0].uuid, users[1].uuid);
  assert.equal(otherNodes[0].multiplex, undefined);
  const clash = await subscribe(2, "clash");
  assert.equal(clash.status, 200);
  assert.deepEqual(
    (await clash.json()).proxies.find((n) => n.type === "vless").smux[
      "brutal-opts"
    ],
    { enabled: true, up: 20, down: 80 },
  );
  for (const flag of [
    "base64",
    "stash",
    "shadowrocket",
    "surge",
    "surfboard",
    "quantumult-x",
    "loon",
    "shadowsocks",
  ]) {
    const response = await subscribe(2, flag);
    assert.equal(response.status, 422, flag);
    assert.match((await response.json()).error.message, /没有匹配.*兼容/);
  }

  const before = await h.one(
    "SELECT revision,protocol_settings FROM v2_server WHERE id=?",
    root.id,
  );
  for (const invalid of [
    null,
    [],
    { enabled: true, min_streams: 8 },
    { enabled: true, max_connections: 1, max_streams: 1 },
    { enabled: true, brutal: { enabled: true, up_mbps: 20, down_mbps: 0 } },
    { ...brutal, max_connections: 1 },
    { enabled: false, padding: true },
    { enabled: true, unknown: true },
  ])
    await update(root.id, invalid, 422);
  assert.deepEqual(
    await h.one(
      "SELECT revision,protocol_settings FROM v2_server WHERE id=?",
      root.id,
    ),
    before,
  );
  assert.equal(
    (await subscribe(2, "sing-box", { "if-none-match": oldEtag })).status,
    304,
  );
  const nodeBefore = await nodeRequest(root.id, 1);
  const nodeEtag = nodeBefore.headers.get("etag");
  await nodeBefore.text();
  await update(root.id, brutal);
  const changed = await subscribe(2, "sing-box", { "if-none-match": oldEtag });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get("etag"), oldEtag);
  for (const n of (await changed.json()).outbounds.filter(
    (n) => n.type === "vmess",
  ))
    assert.deepEqual(n.multiplex.brutal, {
      enabled: true,
      up_mbps: 20,
      down_mbps: 80,
    });
  const nodeChanged = await nodeRequest(root.id, 2, "config", {
    "if-none-match": nodeEtag,
  });
  assert.equal(nodeChanged.status, 200);
  assert.notEqual(nodeChanged.headers.get("etag"), nodeEtag);
  assert.deepEqual((await nodeChanged.json()).multiplex.brutal, {
    enabled: true,
    up_mbps: 80,
    down_mbps: 20,
  });
  assert.deepEqual(
    (await list()).find((n) => n.id === alias.id).protocol_settings.multiplex,
    (await list()).find((n) => n.id === root.id).protocol_settings.multiplex,
  );
  await update(root.id, {});
  const plain = await subscribe(2, "base64");
  assert.equal(plain.status, 200);
  const uris = Buffer.from(await plain.text(), "base64")
    .toString()
    .split("\n");
  assert.equal(uris.length, 2);
  assert.ok(uris.every((uri) => uri.startsWith("vmess://")));
  for (const n of (await h.api(U + "/server/fetch", 2)).filter(
    (n) => n.protocol === "vmess",
  ))
    assert.equal(n.multiplex, undefined);
  console.log(
    "✓ Multiplex: V1/V2 configuration, 20/80 client→80/20 server rates, public/group/user isolation, aliases, rejected updates, ETags and incompatible-format errors",
  );
} finally {
  await h.dispose();
}
