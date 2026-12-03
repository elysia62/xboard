import { readJson } from "./protocol-fixtures.ts";
import type {
  SingDocument,
  NodeConfiguration,
  ErrorDocument,
} from "./protocol-fixtures.ts";
import type { SubscriptionNode } from "../packages/contracts/src/index.ts";
import { required } from "./test-types.ts";
import type { AdminNode, UserCredential } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { A, U, harness, nodeEditInput } from "./harness.ts";
const h = await harness(3),
  path = A + "/server/manage";
const list = () => h.api<AdminNode[]>(path + "/getNodes?all=1", 1);
const create = async (name: string, extra = {}) => {
  await h.api(path + "/save", 1, {
    name,
    type: "hysteria2",
    host: "2001:db8::1",
    port: 443,
    server_port: 8443,
    group_ids: [1],
    protocol_settings: {
      tls: { enabled: true },
      hysteria2: { ports: "20000-21000,443", hop_interval: 15 },
    },
    ...extra,
  });
  return required((await list()).find((n) => n.name === name));
};
const update = async (
  id: number,
  ports: unknown,
  hop_interval: unknown,
  expected = 200,
) => {
  const n = required((await list()).find((n) => n.id === id));
  return h.api(
    path + "/save",
    1,
    {
      ...nodeEditInput(n),
      request_id: randomUUID(),
      protocol_settings: {
        ...n.protocol_settings,
        hysteria2: { ...n.protocol_settings.hysteria2, ports, hop_interval },
      },
    },
    expected,
  );
};
try {
  await h.grant(2);
  await h.grant(3, { group_id: 2 });
  const user = required(
    await h.one<UserCredential>("SELECT * FROM v2_user WHERE id=2"),
  );
  const subscribe = (flag: string, headers = {}) =>
    h.mf.dispatchFetch(
      `https://api.test/api/v1/client/subscribe?token=${user.token}&flag=${flag}`,
      { headers },
    );
  const root = await create("Hopping root");
  assert.equal(root.protocol_settings.hysteria2.ports, "443,20000-21000");
  assert.equal(root.port, 443);
  assert.equal(root.server_port, 8443);
  const alias = await create("Hopping alias", {
    parent_id: root.id,
    parent_revision: root.revision,
    host: "alias.example.test",
  });
  assert.deepEqual(
    alias.protocol_settings.hysteria2,
    root.protocol_settings.hysteria2,
  );
  const publicNodes = await h.api<SubscriptionNode[]>(U + "/server/fetch", 2);
  assert.equal(publicNodes.length, 2);
  assert.equal(required(required(publicNodes[0]).hysteria2).hop_interval, 15);
  assert.equal("server_port" in required(publicNodes[0]), false);
  assert.deepEqual(await h.api<SubscriptionNode[]>(U + "/server/fetch", 3), []);
  const configResponse = await h.mf.dispatchFetch(
    `https://api.test/api/v1/server/UniProxy/config?node_id=${root.id}`,
    { headers: { authorization: "Bearer " + h.nodeToken } },
  );
  assert.equal(configResponse.status, 200);
  const config = await readJson<NodeConfiguration>(configResponse);
  assert.equal(config.server_port, 8443);
  assert.equal(config.ports, undefined);
  const first = await subscribe("sing-box");
  assert.equal(first.status, 200);
  const oldEtag = first.headers.get("etag");
  const outbounds = (await readJson<SingDocument>(first)).outbounds.filter(
    (n) => n.type === "hysteria2",
  );
  assert.equal(outbounds.length, 2);
  for (const n of outbounds) {
    assert.deepEqual(n.server_ports, ["443:443", "20000:21000"]);
    assert.equal(n.server_port, undefined);
    assert.equal(n.hop_interval, "15s");
  }
  for (const flag of ["base64", "stash", "shadowrocket"]) {
    const response = await subscribe(flag);
    assert.equal(response.status, 422, flag);
    assert.match(
      (await readJson<ErrorDocument>(response)).error.message,
      /没有匹配.*兼容/,
    );
  }
  const before = required(
    await h.one(
      "SELECT revision,protocol_settings FROM v2_server WHERE id=?",
      root.id,
    ),
  );
  for (const [ports, interval] of [
    ["1-5,5-9", 30],
    ["1", 30],
    ["1,2", 4],
    ["", 15],
    ["1,2\n", 30],
  ])
    await update(root.id, ports, interval, 422);
  assert.deepEqual(
    required(
      await h.one(
        "SELECT revision,protocol_settings FROM v2_server WHERE id=?",
        root.id,
      ),
    ),
    before,
  );
  await update(root.id, "65535,1-2", 30);
  const changed = await subscribe("sing-box", { "if-none-match": oldEtag });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get("etag"), oldEtag);
  for (const n of (await readJson<SingDocument>(changed)).outbounds.filter(
    (n) => n.type === "hysteria2",
  )) {
    assert.deepEqual(n.server_ports, ["1:2", "65535:65535"]);
    assert.equal(n.hop_interval, "30s");
  }
  const uriResponse = await subscribe("base64");
  assert.equal(uriResponse.status, 200);
  const uris = Buffer.from(await uriResponse.text(), "base64").toString();
  assert.match(uris, /@\[2001:db8::1\]:1-2,65535\?/);
  assert.match(uris, /@alias\.example\.test:1-2,65535\?/);
  await update(root.id, "", 30);
  const disabled = await subscribe("sing-box");
  for (const n of (await readJson<SingDocument>(disabled)).outbounds.filter(
    (n) => n.type === "hysteria2",
  )) {
    assert.equal(n.server_port, 443);
    assert.equal(n.server_ports, undefined);
    assert.equal(n.hop_interval, undefined);
  }
  console.log(
    "✓ Hysteria 2 hopping: API validation, alias inheritance, listener separation, public projection, subscription filtering and cache invalidation",
  );
} finally {
  await h.dispose();
}
