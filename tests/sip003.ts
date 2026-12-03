import { readJson } from "./protocol-fixtures.ts";
import type {
  ClashDocument,
  SingDocument,
  NodeConfiguration,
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
const sip003 = {
  enabled: true,
  host: "ws.example.test",
  path: "/ws;a=b",
  tls: true,
  mux: false,
};
const opts = "mode=websocket;host=ws.example.test;path=/ws\\;a\\=b;mux=0;tls";
const input = {
  name: "SIP003 API",
  type: "shadowsocks",
  host: "ss.example.test",
  port: 443,
  server_port: 8443,
  group_ids: [1],
  protocol_settings: { sip003 },
};
const list = () => h.api<AdminNode[]>(base + "/getNodes?all=1", 1),
  get = async (id: number) => required((await list()).find((n) => n.id === id));
const update = (node: AdminNode, settings: RawSettings, expected = 200) =>
  h.api(
    base + "/save",
    1,
    {
      ...nodeEditInput(node),
      request_id: randomUUID(),
      protocol_settings: settings,
    },
    expected,
  );
try {
  await h.grant(2);
  await h.grant(3, { group_id: 2 });
  await h.api(base + "/save", 2, input, 403);
  await h.api(base + "/save", 1, input);
  let node = required((await list()).find((n) => n.name === input.name));
  assert.deepEqual(node.protocol_settings.sip003, sip003);
  const token = required(
    await h.one<UserCredential>("SELECT token FROM v2_user WHERE id=2"),
  ).token;
  const sub = (flag: string, headers = {}) =>
    h.mf.dispatchFetch(
      `https://api.test/api/v1/client/subscribe?token=${token}&flag=${flag}`,
      { headers },
    );
  const cfg = (path = "/api/v1/server/UniProxy/config", headers = {}) =>
    h.mf.dispatchFetch(
      `https://api.test${path}?token=${h.nodeToken}&node_id=${node.id}`,
      { headers },
    );
  const response = await cfg(),
    oldConfig = response.headers.get("etag"),
    config = await readJson<NodeConfiguration>(response);
  assert.equal(config.plugin, "v2ray-plugin");
  assert.equal(config.plugin_opts, opts);
  assert.equal(config.network, "tcp");
  assert.equal(config.tls, 0);
  const v2 = await cfg("/api/v2/server/config");
  assert.deepEqual(await readJson<NodeConfiguration>(v2), config);
  assert.equal(
    (
      await cfg("/api/v1/server/UniProxy/config", {
        "if-none-match": oldConfig,
      })
    ).status,
    304,
  );
  assert.equal(
    (await cfg("/api/v1/server/ShadowsocksTidalab/user")).status,
    422,
  );
  const userNodes = await h.api<SubscriptionNode[]>(U + "/server/fetch", 2);
  assert.deepEqual(required(userNodes[0]).sip003, sip003);
  assert.equal(
    (await h.api<SubscriptionNode[]>(U + "/server/fetch", 3)).length,
    0,
  );
  const raw = await sub("clash"),
    oldSub = raw.headers.get("etag"),
    clash = await readJson<ClashDocument>(raw);
  assert.deepEqual(required(clash.proxies[0])["plugin-opts"], {
    mode: "websocket",
    host: sip003.host,
    path: sip003.path,
    tls: true,
    mux: false,
    "skip-cert-verify": false,
  });
  const sing = await readJson<SingDocument>(await sub("sing_box"));
  assert.equal(
    required(sing.outbounds.find((p) => p.type === "shadowsocks")).plugin_opts,
    opts,
  );
  const uri = new URL(
    Buffer.from(await (await sub("base64")).text(), "base64").toString(),
  );
  assert.equal(uri.searchParams.get("plugin"), "v2ray-plugin;" + opts);
  for (const flag of [
    "surge",
    "quantumult_x",
    "loon",
    "stash",
    "surfboard",
    "shadowrocket",
  ])
    assert.equal((await sub(flag)).status, 422, flag);
  for (const bad of [
    { ...sip003, plugin: "obfs-local" },
    { ...sip003, host: "" },
    { ...sip003, path: "/bad?ed=100" },
    { ...sip003, path: "/bad%2Fpath" },
    { ...sip003, tls: "true" },
    { ...sip003, skip_cert_verify: true },
    { ...sip003, cert: "/private/file" },
    { ...sip003, enabled: false },
  ])
    await update(node, { ...node.protocol_settings, sip003: bad }, 422);
  for (const field of ["plugin", "plugin_opts", "path", "unsupported"])
    await update(
      node,
      { ...node.protocol_settings, [field]: "must not be discarded" },
      422,
    );
  assert.deepEqual(
    (await get(node.id)).protocol_settings,
    node.protocol_settings,
  );
  assert.equal((await get(node.id)).revision, node.revision);
  await update(
    node,
    { ...node.protocol_settings, tls: { enabled: true } },
    422,
  );
  await h.api(
    base + "/save",
    1,
    { ...input, name: "not-SS", type: "vless" },
    422,
  );
  const disabled = {
    enabled: false,
    host: "",
    path: "/",
    tls: false,
    mux: true,
  };
  await update(node, { ...node.protocol_settings, sip003: disabled });
  node = await get(node.id);
  const changed = await cfg("/api/v1/server/UniProxy/config", {
    "if-none-match": oldConfig,
  });
  assert.equal(changed.status, 200);
  assert.equal((await readJson<NodeConfiguration>(changed)).plugin, null);
  const changedSub = await sub("clash", { "if-none-match": oldSub });
  assert.equal(changedSub.status, 200);
  assert.equal(
    required((await readJson<ClashDocument>(changedSub)).proxies[0]).plugin,
    undefined,
  );
  assert.equal(
    (await cfg("/api/v1/server/ShadowsocksTidalab/user")).status,
    200,
  );
  for (const cipher of ["2022-blake3-aes-128-gcm", "2022-blake3-aes-256-gcm"]) {
    await update(node, {
      ...node.protocol_settings,
      cipher,
      ss2022: {
        server_key: Buffer.alloc(cipher.includes("128") ? 16 : 32, 7).toString(
          "base64",
        ),
      },
      sip003,
    });
    node = await get(node.id);
    const c = await readJson<NodeConfiguration>(await cfg());
    assert.equal(c.plugin_opts, opts);
    assert.equal(c.server_key, node.protocol_settings.ss2022.server_key);
    const p = (await readJson<ClashDocument>(await sub("clash"))).proxies[0];
    assert.equal(required(p).plugin, "v2ray-plugin");
    assert.equal(required(required(p).password).split(":").length, 2);
  }
  for (const type of [
    "vmess",
    "vless",
    "trojan",
    "shadowsocks",
    "hysteria2",
    "tuic",
    "anytls",
    "naive",
  ]) {
    const name = "strict-fixture-" + type;
    await h.api(base + "/save", 1, {
      ...input,
      name,
      type,
      protocol_settings: {
        tls: {
          enabled: type !== "shadowsocks",
          server_name: "ws.example.test",
        },
      },
    });
    assert.ok((await list()).some((n) => n.name === name));
  }
  console.log(
    "✓ SIP003 strict save/entitlements, V1/V2 node config and legacy refusal, public preview, 3 subscription formats/6 filtered profiles, SS2022 identity keys, config/subscription cache invalidation",
  );
} finally {
  await h.dispose();
}
