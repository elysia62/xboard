import { readJson } from "./protocol-fixtures.ts";
import type {
  RawSettings,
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
  base = A + "/server/manage";
const defaults = {
  kernel_type: "",
  custom_outbounds: [],
  custom_routes: [],
  cert_config: null,
};
const secrets = [
  "fixture-outbound-password",
  "fixture-dns-api-token",
  "fixture-private-key-bytes",
];
const sing: RawSettings & {
  custom_routes: Record<string, unknown>[];
  custom_outbounds: {
    tag: string;
    protocol: string;
    settings: Record<string, unknown>;
  }[];
  cert_config: Record<string, unknown> & { dns_env: Record<string, string> };
  kernel_type: string;
} = {
  kernel_type: "singbox",
  custom_outbounds: [
    {
      tag: "egress",
      protocol: "socks",
      settings: {
        server: "127.0.0.1",
        server_port: 1080,
        username: "fixture",
        password: required(secrets[0]),
      },
    },
  ],
  custom_routes: [
    {
      domain_suffix: ["example.test"],
      port: [443],
      network: ["tcp"],
      outbound: "egress",
    },
  ],
  cert_config: {
    cert_mode: "dns",
    domain: "cert.example.test",
    email: "admin@example.test",
    dns_provider: "cloudflare",
    dns_env: { CLOUDFLARE_DNS_API_TOKEN: required(secrets[1]) },
  },
};
const xray = {
  kernel_type: "xray",
  custom_outbounds: [
    {
      tag: "egress",
      protocol: "socks",
      settings: {
        servers: [
          {
            address: "127.0.0.1",
            port: 1080,
            users: [{ user: "fixture", pass: secrets[0] }],
          },
        ],
      },
      proxy_tag: "direct",
    },
  ],
  custom_routes: [
    {
      type: "field",
      domain: ["domain:example.test"],
      port: "443",
      network: "tcp",
      outboundTag: "egress",
    },
  ],
  cert_config: {
    cert_mode: "file",
    cert_file: "/etc/xboard/cert.pem",
    key_file: "/etc/xboard/key.pem",
  },
};
const list = () => h.api<AdminNode[]>(base + "/getNodes?all=1", 1);
const get = async (id: number) =>
  required((await list()).find((n) => n.id === id));
const create = async (name: string, node: unknown, extra = {}) => {
  await h.api(base + "/save", 1, {
    name,
    type: "trojan",
    host: "node.example.test",
    port: 443,
    server_port: 8443,
    group_ids: [1],
    protocol_settings: {
      tls: { enabled: true, server_name: "cert.example.test" },
      node,
    },
    ...extra,
  });
  return required((await list()).find((n) => n.name === name));
};
const update = async (id: number, node: unknown, expected = 200) => {
  const n = await get(id);
  const response = await h.request(base + "/save", 1, {
    ...nodeEditInput(n),
    request_id: randomUUID(),
    protocol_settings: { ...n.protocol_settings, node },
  });
  const value = await readJson<ErrorDocument>(response);
  assert.equal(response.status, expected, JSON.stringify(value));
  if (!response.ok) {
    assert.equal(value.error.request_id, response.headers.get("x-request-id"));
    for (const secret of secrets)
      assert.ok(!JSON.stringify(value).includes(secret));
  }
  return value;
};
const nodeResponse = (id: number, version = 1, headers = {}) =>
  h.mf.dispatchFetch(
    `https://api.test/api/${version === 1 ? "v1/server/UniProxy" : "v2/server"}/config?node_id=${id}`,
    { headers: { authorization: "Bearer " + h.nodeToken, ...headers } },
  );
const assertNodeOnly = (text: string) => {
  for (const secret of secrets) assert.ok(!text.includes(secret));
  for (const field of [
    "custom_outbounds",
    "custom_routes",
    "cert_config",
    "kernel_type",
    "dns_env",
    "cert_content",
    "key_content",
  ])
    assert.ok(
      !text.includes(field),
      field + " must not enter user-visible data",
    );
};
try {
  await h.grant(2);
  await h.grant(3, { group_id: 2 });
  const user = required(
    await h.one<UserCredential>("SELECT * FROM v2_user WHERE id=2"),
  );
  const subscribe = (flag = "sing-box", headers = {}) =>
    h.mf.dispatchFetch(
      `https://api.test/api/v1/client/subscribe?token=${user.token}&flag=${flag}`,
      { headers },
    );
  const root = await create("Node config root", sing);
  const alias = await create("Node config alias", sing, {
    parent_id: root.id,
    parent_revision: root.revision,
    host: "alias.example.test",
  });
  const other = await create("Xray private config", xray, { group_ids: [2] });
  assert.deepEqual(root.protocol_settings.node, sing);
  assert.deepEqual(alias.protocol_settings.node, sing);
  const stored = required(
    await h.one<{ protocol_settings: string }>(
      "SELECT protocol_settings FROM v2_server WHERE id=?",
      root.id,
    ),
  );
  assert.deepEqual(JSON.parse(required(stored).protocol_settings).node, sing);

  for (const n of [root, other]) {
    const expected: RawSettings = n.id === root.id ? sing : xray;
    const a = await nodeResponse(n.id, 1),
      b = await nodeResponse(n.id, 2);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    const config = await readJson<NodeConfiguration>(a);
    assert.deepEqual(config, await readJson<NodeConfiguration>(b));
    for (const field of [
      "kernel_type",
      "custom_outbounds",
      "custom_routes",
      "cert_config",
    ])
      assert.deepEqual(config[field], expected[field], field);
    assert.equal(config.node, undefined);
    assert.equal(config.server_port, 8443);
    assert.equal(
      (await nodeResponse(n.id, 2, { "if-none-match": a.headers.get("etag") }))
        .status,
      304,
    );
  }
  assert.equal((await nodeResponse(alias.id, 1)).status, 403);
  assert.equal(
    (await nodeResponse(root.id, 2, { authorization: "Bearer wrong-token" }))
      .status,
    403,
  );
  await h.api<AdminNode[]>(base + "/getNodes?all=1", 2, undefined, 403);
  const legacyPath = `https://api.test/api/v1/server/TrojanTidalab/config?node_id=${root.id}&token=${h.nodeToken}&local_port=10085`;
  const legacy = await h.mf.dispatchFetch(legacyPath);
  assert.equal(legacy.status, 422);
  assert.match(
    (await readJson<ErrorDocument>(legacy)).error.message,
    /UniProxy.*V2/,
  );

  const public2 = await h.api<SubscriptionNode[]>(U + "/server/fetch", 2);
  const public3 = await h.api<SubscriptionNode[]>(U + "/server/fetch", 3);
  assert.deepEqual(
    public2.map((n) => n.id),
    [root.id, alias.id],
  );
  assert.deepEqual(
    public3.map((n) => n.id),
    [other.id],
  );
  assertNodeOnly(JSON.stringify([public2, public3]));
  for (const n of [...public2, ...public3])
    assert.equal(Object.hasOwn(n, "node"), false);
  const subscription = await subscribe();
  assert.equal(subscription.status, 200);
  const subscriptionEtag = subscription.headers.get("etag");
  const originalContent = await subscription.text();
  assertNodeOnly(originalContent);
  assert.equal(
    JSON.parse(originalContent).outbounds.filter(
      (n: import("./protocol-fixtures.ts").ClientProxy) => n.type === "trojan",
    ).length,
    2,
  );
  for (const flag of ["clash", "base64"]) {
    const response = await subscribe(flag);
    assert.equal(response.status, 200);
    const content = await response.text();
    assertNodeOnly(
      flag === "base64" ? Buffer.from(content, "base64").toString() : content,
    );
  }

  const copy = await h.api<{ id: number }>(base + "/copy", 1, {
    id: root.id,
    revision: root.revision,
    name: "Disabled config copy",
    request_id: randomUUID(),
  });
  const copied = await get(copy.id);
  assert.equal(copied.enabled, 0);
  assert.equal(copied.show, 0);
  assert.equal(copied.parent_id, null);
  assert.deepEqual(copied.protocol_settings.node, sing);
  assert.notEqual(copied.subscription_id, root.subscription_id);

  const before = required(
    await h.one(
      "SELECT revision,protocol_settings FROM v2_server WHERE id=?",
      root.id,
    ),
  );
  const beforeNode = await nodeResponse(root.id);
  const beforeEtag = beforeNode.headers.get("etag");
  await beforeNode.text();
  const invalid = [
    null,
    [],
    { ...sing, kernel_type: "" },
    {
      ...sing,
      custom_routes: [{ ...sing.custom_routes[0], outbound: "missing" }],
    },
    {
      ...sing,
      custom_outbounds: [{ ...sing.custom_outbounds[0], tag: "DiReCt" }],
    },
    {
      ...sing,
      custom_outbounds: [
        {
          ...sing.custom_outbounds[0],
          settings: {
            ...required(sing.custom_outbounds[0]).settings,
            type: "http",
          },
        },
      ],
    },
    {
      ...sing,
      custom_outbounds: [
        {
          ...sing.custom_outbounds[0],
          settings: {
            ...required(sing.custom_outbounds[0]).settings,
            detour: "egress",
          },
        },
      ],
    },
    {
      ...sing,
      custom_outbounds: [
        {
          ...sing.custom_outbounds[0],
          settings: {
            ...required(sing.custom_outbounds[0]).settings,
            payload: "a".repeat(65536),
          },
        },
      ],
    },
    {
      ...sing,
      cert_config: {
        ...sing.cert_config,
        dns_env: { UNKNOWN_TOKEN: secrets[1] },
      },
    },
    {
      ...sing,
      cert_config: {
        cert_mode: "content",
        cert_content: secrets[2],
        key_content: secrets[2],
      },
    },
    {
      ...sing,
      cert_config: {
        cert_mode: "file",
        cert_file: "relative.pem",
        key_file: "/key.pem",
      },
    },
    { ...sing, cert_config: { cert_mode: "none" } },
  ];
  for (const value of invalid) await update(root.id, value, 422);
  assert.deepEqual(
    required(
      await h.one(
        "SELECT revision,protocol_settings FROM v2_server WHERE id=?",
        root.id,
      ),
    ),
    before,
  );
  assert.deepEqual((await get(alias.id)).protocol_settings.node, sing);
  assert.equal(
    (await nodeResponse(root.id, 2, { "if-none-match": beforeEtag })).status,
    304,
  );

  const changedNode = structuredClone(sing);
  changedNode.custom_routes = [
    { domain_suffix: ["changed.example.test"], outbound: "direct" },
  ];
  changedNode.cert_config.dns_env.CLOUDFLARE_DNS_API_TOKEN =
    "fixture-rotated-dns-token";
  secrets.push(
    required(changedNode.cert_config.dns_env.CLOUDFLARE_DNS_API_TOKEN),
  );
  await update(root.id, changedNode);
  assert.deepEqual((await get(alias.id)).protocol_settings.node, changedNode);
  assert.deepEqual((await get(copy.id)).protocol_settings.node, sing);
  const changed = await nodeResponse(root.id, 2, {
    "if-none-match": beforeEtag,
  });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get("etag"), beforeEtag);
  assert.deepEqual(
    (await readJson<NodeConfiguration>(changed)).cert_config,
    changedNode.cert_config,
  );
  // These values are node-private: a private-only change must not alter subscriber content.
  assert.equal(
    (await subscribe("sing-box", { "if-none-match": subscriptionEtag })).status,
    304,
  );
  const unchanged = await subscribe();
  assert.equal(await unchanged.text(), originalContent);
  assertNodeOnly(
    JSON.stringify(await h.api<SubscriptionNode[]>(U + "/server/fetch", 2)),
  );

  const certBody = Buffer.from("shape-only-certificate-fixture").toString(
    "base64",
  );
  const keyBody = Buffer.from(secrets[2]).toString("base64");
  const contentCert = {
    cert_mode: "content",
    cert_content: `-----BEGIN CERTIFICATE-----\n${certBody}\n-----END CERTIFICATE-----`,
    key_content: `-----BEGIN PRIVATE KEY-----\n${keyBody}\n-----END PRIVATE KEY-----`,
  };
  secrets.push(keyBody);
  await update(root.id, { cert_config: contentCert });
  const inlineResponse = await nodeResponse(root.id);
  assert.equal(inlineResponse.status, 200);
  const inline = await readJson<NodeConfiguration>(inlineResponse);
  assert.deepEqual(inline.cert_config, contentCert);
  assert.deepEqual(inline.custom_outbounds, []);
  assert.deepEqual(inline.custom_routes, []);
  assert.equal(inline.kernel_type, undefined);
  assertNodeOnly(await (await subscribe()).text());
  assertNodeOnly(
    JSON.stringify(await h.api<SubscriptionNode[]>(U + "/server/fetch", 2)),
  );
  await update(root.id, {
    cert_config: {
      cert_mode: "http",
      domain: "cert.example.test",
      email: "admin@example.test",
    },
  });
  const http = await readJson<NodeConfiguration>(
    await nodeResponse(root.id, 2),
  );
  assert.equal(required(http.cert_config).http_port, 80);
  const previous = await nodeResponse(root.id);
  const previousEtag = previous.headers.get("etag");
  await previous.text();
  await update(root.id, {});
  const cleared = await nodeResponse(root.id, 2, {
    "if-none-match": previousEtag,
  });
  assert.equal(cleared.status, 200);
  assert.notEqual(cleared.headers.get("etag"), previousEtag);
  const clearedConfig = await readJson<NodeConfiguration>(cleared);
  assert.equal(clearedConfig.kernel_type, undefined);
  assert.deepEqual(clearedConfig.custom_outbounds, []);
  assert.deepEqual(clearedConfig.custom_routes, []);
  assert.equal(clearedConfig.cert_config, null);
  assert.deepEqual((await get(root.id)).protocol_settings.node, defaults);
  assert.deepEqual((await get(alias.id)).protocol_settings.node, defaults);
  assert.deepEqual((await get(copy.id)).protocol_settings.node, sing);
  assert.equal((await h.mf.dispatchFetch(legacyPath)).status, 200);
  assert.equal(
    (await subscribe("sing-box", { "if-none-match": subscriptionEtag })).status,
    304,
  );
  const audits = await h.db.prepare("SELECT * FROM audit_log").all();
  for (const secret of secrets)
    assert.ok(!JSON.stringify(audits.results).includes(secret));
  console.log(
    `✓ Node configuration: Sing-box/Xray V1/V2 output, private secrets, group isolation, aliases/copy, ${invalid.length} atomic rejections, certificate/default clearing, legacy capability guard and ETags`,
  );
} finally {
  await h.dispose();
}
