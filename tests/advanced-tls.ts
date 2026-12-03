import { readJson } from "./protocol-fixtures.ts";
import type {
  ClashDocument,
  ClientDocument,
  NodeConfiguration,
} from "./protocol-fixtures.ts";
import type { SubscriptionNode } from "../packages/contracts/src/index.ts";
import { required } from "./test-types.ts";
import type {
  AdminNode,
  GeneratedKeys,
  RawSettings,
  UserCredential,
} from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, randomUUID } from "node:crypto";
import { A, U, harness, nodeEditInput } from "./harness.ts";

const h = await harness(4);
const base = A + "/server/manage";
const list = () => h.api<AdminNode[]>(base + "/getNodes?all=1", 1);
const get = async (id: number) =>
  required((await list()).find((n) => n.id === id));
const generate = (data: unknown, uid = 1, status = 200) =>
  h.api<GeneratedKeys>(base + "/generateKey", uid, data, status);
const make = (name: string, type: string, settings: RawSettings) => ({
  name,
  type,
  host: "edge.example.test",
  port: 443,
  server_port: 8443,
  group_ids: [1],
  protocol_settings: settings,
});
const save = async (value: unknown, status = 200) =>
  h.api(base + "/save", 1, value, status);
const edit = (node: AdminNode, protocol_settings: unknown) => ({
  ...nodeEditInput(node),
  request_id: randomUUID(),
  protocol_settings,
});
const b64 = (pem: string) =>
  pem
    .split(/\r?\n/)
    .filter((line) => !line.startsWith("-----"))
    .join("");
const derive = (raw: Uint8Array) =>
  createPublicKey(
    createPrivateKey({
      key: Buffer.concat([
        Buffer.from("302e020100300506032b656e04220420", "hex"),
        raw,
      ]),
      type: "pkcs8",
      format: "der",
    }),
  ).export({ format: "jwk" }).x;
// OpenSSL's ML-KEM-768 seed-only PKCS#8 representation, independent of the WASM implementation.
const deriveVlessKey = (value: string) => {
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length === 32) return derive(bytes);
  assert.equal(bytes.length, 64);
  const key = createPrivateKey({
    key: Buffer.concat([
      Buffer.from("3054020100300b060960864801650304040204428040", "hex"),
      bytes,
    ]),
    type: "pkcs8",
    format: "der",
  });
  return createPublicKey(key).export({ format: "jwk" }).pub;
};
const checkECH = (pair: GeneratedKeys) => {
  const config = Buffer.from(b64(pair.config), "base64");
  assert.equal(config.readUInt16BE(0), config.length - 2);
  assert.equal(config.readUInt16BE(2), 0xfe0d);
  assert.equal(config.readUInt16BE(7), 0x20);
  assert.equal(config.readUInt16BE(9), 32);
  const key = Buffer.from(b64(pair.key), "base64");
  assert.equal(key.readUInt16BE(0), 32);
  assert.equal(
    derive(key.subarray(2, 34)),
    config.subarray(11, 43).toString("base64url"),
  );
  assert.equal(key.readUInt16BE(34), config.length - 2);
  assert.deepEqual(key.subarray(36), config.subarray(2));
};
try {
  await h.grant(2);
  await h.grant(3, { group_id: 2 });
  const token = required(
    await h.one<UserCredential>("SELECT token FROM v2_user WHERE id=2"),
  ).token;
  const sub = (flag: string, name: string, headers = {}) =>
    h.mf.dispatchFetch(
      `https://api.test/api/v1/client/subscribe?token=${token}&flag=${flag}&filter=${encodeURIComponent(name)}`,
      { headers },
    );
  const config = (id: number, v2 = false, headers = {}) =>
    h.mf.dispatchFetch(
      `https://api.test${v2 ? "/api/v2/server/config" : "/api/v1/server/UniProxy/config"}?token=${h.nodeToken}&node_id=${id}`,
      { headers },
    );
  for (const data of [
    { kind: "ech", public_name: "outer.example.test" },
    { kind: "vless" },
  ])
    await generate(data, 2, 403);
  for (const public_name of [
    "",
    "127.0.0.1",
    "https://outer.test",
    "bad\nname.test",
    "*.test",
    "例子.test",
  ])
    await generate({ kind: "ech", public_name }, 1, 422);
  await generate({ kind: "vless", ticket_seconds: 86401 }, 1, 422);
  for (const key_count of [0, 1.5, 9])
    await generate({ kind: "vless", key_count }, 1, 422);
  for (const options of [
    { key_types: [] },
    { key_types: ["mlkem512"] },
    { key_types: Array(9).fill("mlkem768") },
    { key_count: 1, key_types: ["mlkem768"] },
  ])
    await generate({ kind: "vless", ...options }, 1, 422);
  const ech = await generate({
    kind: "ech",
    public_name: "outer.example.test",
  });
  checkECH(ech);
  checkECH(
    await h.api<GeneratedKeys>(base + "/generateEchKey", 1, {
      public_name: "alternate.example.test",
    }),
  );
  const other = await generate({
    kind: "ech",
    public_name: "outer.example.test",
  });
  assert.notEqual(ech.key, other.key);
  assert.equal(
    required(await h.one<{ n: number }>("SELECT COUNT(*) AS n FROM v2_server"))
      .n,
    0,
    "generation is draft only",
  );

  const staticSettings = {
    tls: {
      enabled: true,
      server_name: "inner.example.test",
      ech: { enabled: true, config: b64(ech.config) },
    },
    ech_private_key: ech.key,
  };
  let first;
  for (const type of [
    "vmess",
    "vless",
    "trojan",
    "anytls",
    "hysteria2",
    "tuic",
    "http",
  ]) {
    const name = `Static ECH ${type}`;
    await save(make(name, type, staticSettings));
    const node = required((await list()).find((n) => n.name === name));
    first ??= node;
    assert.equal(node.protocol_settings.tls.ech.config, ech.config);
    const one = await config(node.id);
    assert.equal(one.status, 200);
    const data = await readJson<NodeConfiguration>(one);
    const two = await config(node.id, true);
    assert.equal(two.status, 200);
    assert.deepEqual(data, await readJson<NodeConfiguration>(two));
    assert.equal(required(data.tls_settings.ech).key, ech.key);
    assert.equal(required(data.tls_settings.ech).config, ech.config);
    if (type === "trojan") {
      const legacy = await h.mf.dispatchFetch(
        `https://api.test/api/v1/server/TrojanTidalab/config?token=${h.nodeToken}&node_id=${node.id}&local_port=8090`,
      );
      assert.equal(
        legacy.status,
        422,
        "Legacy agents must not silently omit ECH",
      );
    }
    for (const flag of ["clash", "sing_box"]) {
      const response = await sub(flag, name);
      if (flag === "clash" && ["tuic", "http"].includes(type)) {
        assert.equal(
          response.status,
          422,
          `${flag}/${type} cannot enforce ECH`,
        );
        continue;
      }
      assert.equal(response.status, 200);
      const value = await readJson<ClientDocument>(response);
      assert.ok(!JSON.stringify(value).includes("ECH KEYS"));
      if (flag === "clash") {
        assert.equal(
          required(required(required(value.proxies)[0])["ech-opts"]).enable,
          true,
        );
        assert.equal(
          required(required(required(value.proxies)[0])["ech-opts"]).config,
          b64(ech.config),
        );
      } else {
        const proxy = required(value.outbounds).find((o) => o.type === type);
        assert.equal(required(required(required(proxy).tls).ech).enabled, true);
        assert.equal(
          required(required(required(required(proxy).tls).ech).config).join(
            "\n",
          ),
          ech.config,
        );
      }
    }
    for (const flag of [
      "base64",
      "surge",
      "quantumult_x",
      "loon",
      "stash",
      "surfboard",
      "shadowrocket",
    ])
      assert.equal(
        (await sub(flag, name)).status,
        422,
        `${flag} cannot discard ECH`,
      );
  }
  console.log(
    "✓ ECH draft generation independently derives X25519 keys; seven protocols preserve public config and private V1/V2 node keys without unsafe format downgrade",
  );

  const initialConfig = await config(required(first).id),
    oldConfigEtag = initialConfig.headers.get("etag");
  await initialConfig.text();
  const initialSub = await sub("clash", required(first).name),
    oldSubEtag = initialSub.headers.get("etag");
  await initialSub.text();
  await save({
    ...make(
      "ECH alias",
      required(first).type,
      required(first).protocol_settings,
    ),
    parent_id: required(first).id,
  });
  await save(
    edit(required(first), {
      ...required(first).protocol_settings,
      tls: {
        ...required(first).protocol_settings.tls,
        ech: { enabled: true, config: other.config, query_server_name: "" },
      },
      ech_private_key: other.key,
    }),
  );
  first = await get(required(first).id);
  assert.deepEqual(
    required((await list()).find((n) => n.name === "ECH alias"))
      .protocol_settings,
    first.protocol_settings,
  );
  const newConfig = await config(first.id, false, {
    "if-none-match": oldConfigEtag,
  });
  assert.equal(newConfig.status, 200);
  assert.equal(
    required((await readJson<NodeConfiguration>(newConfig)).tls_settings.ech)
      .key,
    other.key,
  );
  const newSub = await sub("clash", first.name, {
    "if-none-match": oldSubEtag,
  });
  assert.equal(newSub.status, 200);
  assert.notEqual(newSub.headers.get("etag"), oldSubEtag);
  await newSub.text();

  const pairs = [];
  for (const appearance of ["native", "xorpub", "random"])
    for (const rtt of ["0rtt", "1rtt"]) {
      const pair = await generate({
        kind: "vless",
        appearance,
        rtt,
        ticket_seconds: rtt === "0rtt" ? 600 : 0,
      });
      assert.equal(
        derive(Buffer.from(pair.decryption.split(".").at(-1), "base64url")),
        pair.encryption.split(".").at(-1),
      );
      const name = `Encrypted VLESS ${appearance} ${rtt}`;
      await save(
        make(name, "vless", { encryption: { enabled: true, ...pair } }),
      );
      const node = required((await list()).find((n) => n.name === name));
      pairs.push({ pair, node });
      const value = await readJson<NodeConfiguration>(await config(node.id));
      assert.equal(value.decryption, pair.decryption);
      const clash = await readJson<ClashDocument>(await sub("clash", name));
      assert.equal(required(clash.proxies[0]).encryption, pair.encryption);
      assert.ok(!JSON.stringify(clash).includes(pair.decryption));
      const uri = new URL(
        Buffer.from(await (await sub("base64", name)).text(), "base64")
          .toString()
          .trim(),
      );
      assert.equal(uri.searchParams.get("encryption"), pair.encryption);
      assert.equal((await sub("sing_box", name)).status, 422);
      assert.equal((await sub("shadowrocket", name)).status, 422);
    }
  const copied = await h.api<{ id: number }>(base + "/copy", 1, {
    id: required(pairs[0]).node.id,
    revision: required(pairs[0]).node.revision,
    request_id: randomUUID(),
    name: "Encryption copy",
  });
  const copy = await get(copied.id);
  assert.equal(copy.enabled, 0);
  assert.notEqual(
    copy.protocol_settings.encryption.encryption,
    required(pairs[0]).pair.encryption,
  );
  assert.equal(
    derive(
      Buffer.from(
        copy.protocol_settings.encryption.decryption.split(".").at(-1),
        "base64url",
      ),
    ),
    copy.protocol_settings.encryption.encryption.split(".").at(-1),
  );

  const kinds = Array.from({ length: 8 }, (_, index) =>
    index % 2 === 0 ? "mlkem768" : "x25519",
  );
  const chain = await generate({
    kind: "vless",
    appearance: "xorpub",
    key_types: kinds,
  });
  const publicKeys = chain.encryption.split(".").slice(3);
  const privateKeys = chain.decryption.split(".").slice(3);
  const deriveChain = (keys: string[]) => keys.map(deriveVlessKey);
  const keySizes = kinds.map((type) => (type === "mlkem768" ? 1184 : 32));
  assert.deepEqual(
    publicKeys.map((key: string) => Buffer.from(key, "base64url").length),
    keySizes,
  );
  assert.equal(new Set(publicKeys).size, 8);
  assert.deepEqual(deriveChain(privateKeys), publicKeys);
  const clientPrefix = "mlkem768x25519plus.xorpub.0rtt.100-35-80.100-1-2";
  const serverPrefix = "mlkem768x25519plus.xorpub.300-600s.100-120-150";
  const ordered = {
    enabled: true,
    encryption: [clientPrefix, ...publicKeys].join("."),
    decryption: [serverPrefix, ...privateKeys].join("."),
  };
  const chainName = "Ordered VLESS authentication";
  await save(make(chainName, "vless", { encryption: ordered }));
  const source = required((await list()).find((n) => n.name === chainName));
  assert.deepEqual(source.protocol_settings.encryption, ordered);
  for (const v2 of [false, true]) {
    const authenticated = await readJson<NodeConfiguration>(
      await config(source.id, v2),
    );
    assert.equal(authenticated.decryption, ordered.decryption);
  }
  const subscribed = await readJson<ClashDocument>(
    await sub("clash", chainName),
  );
  assert.equal(required(subscribed.proxies[0]).encryption, ordered.encryption);
  const publicUri = Buffer.from(
    await (await sub("base64", chainName)).text(),
    "base64",
  )
    .toString()
    .trim();
  assert.equal(
    new URL(publicUri).searchParams.get("encryption"),
    ordered.encryption,
  );
  for (const key of privateKeys) {
    assert.ok(!JSON.stringify(subscribed).includes(key));
    assert.ok(!publicUri.includes(key));
  }
  const copyRequest = {
    id: source.id,
    revision: source.revision,
    request_id: randomUUID(),
    name: "Independent chain",
  };
  const cloned = await h.api<{ id: number }>(base + "/copy", 1, copyRequest);
  assert.deepEqual(
    await h.api<{ id: number }>(base + "/copy", 1, copyRequest),
    cloned,
  );
  const rotated = (await get(cloned.id)).protocol_settings.encryption;
  const rotatedKeys = rotated.encryption.split(".").slice(-8);
  const rotatedPrivate = rotated.decryption.split(".").slice(-8);
  assert.equal(rotated.encryption, [clientPrefix, ...rotatedKeys].join("."));
  assert.equal(rotated.decryption, [serverPrefix, ...rotatedPrivate].join("."));
  assert.deepEqual(deriveChain(rotatedPrivate), rotatedKeys);
  assert.deepEqual(
    rotatedKeys.map((key: string) => Buffer.from(key, "base64url").length),
    keySizes,
  );
  assert.equal(new Set([...rotatedKeys, ...publicKeys]).size, 16);
  const reordered = {
    ...ordered,
    decryption: [serverPrefix, ...privateKeys.toReversed()].join("."),
  };
  const wrongOrder = await h.request(
    base + "/save",
    1,
    edit(source, { ...source.protocol_settings, encryption: reordered }),
  );
  assert.equal(wrongOrder.status, 422);
  const rejectedText = await wrongOrder.text();
  for (const key of privateKeys) assert.ok(!rejectedText.includes(key));
  const unchanged = await get(source.id);
  assert.equal(unchanged.revision, source.revision);
  assert.deepEqual(unchanged.protocol_settings.encryption, ordered);
  console.log(
    "✓ eight mixed X25519/ML-KEM-768 keys and independent padding survive V1/V2, Mihomo and URI output. Copy rotates every pair in order, each public key matches independent OpenSSL derivation",
  );
  const large = await generate({
    kind: "vless",
    key_types: Array(8).fill("mlkem768"),
  });
  assert.ok(large.encryption.length > 12000);
  const largeName = "Large ML-KEM chain";
  await save(
    make(largeName, "vless", { encryption: { enabled: true, ...large } }),
  );
  assert.equal(
    required(
      (await readJson<ClashDocument>(await sub("clash", largeName))).proxies[0],
    ).encryption,
    large.encryption,
  );
  const largeUri = new URL(
    Buffer.from(await (await sub("base64", largeName)).text(), "base64")
      .toString()
      .trim(),
  );
  assert.equal(largeUri.searchParams.get("encryption"), large.encryption);

  await save(
    make("ECH with encryption", "vless", {
      ...staticSettings,
      encryption: { enabled: true, ...required(pairs[0]).pair },
    }),
  );
  assert.equal((await sub("clash", "ECH with encryption")).status, 200);
  assert.equal((await sub("base64", "ECH with encryption")).status, 422);
  assert.equal((await sub("sing_box", "ECH with encryption")).status, 422);
  const dns = make("DNS ECH", "vless", {
    tls: {
      enabled: true,
      server_name: "inner.example.test",
      ech: { enabled: true, query_server_name: "dns.example.test" },
    },
  });
  await save(dns);
  assert.equal(
    (await sub("sing_box", dns.name)).status,
    422,
    "DNS ECH needs an explicitly configured resolver",
  );
  assert.equal((await sub("clash", dns.name)).status, 422);
  for (const [format, content] of [
    [
      "clash",
      {
        dns: { enable: true, nameserver: ["udp://127.0.0.1:5353"] },
        "proxy-groups": [
          { name: "PROXY", type: "select", proxies: ["$nodes"] },
        ],
        rules: ["MATCH,PROXY"],
      },
    ],
    [
      "sing_box",
      {
        dns: {
          servers: [
            {
              type: "udp",
              tag: "resolver",
              server: "127.0.0.1",
              server_port: 5353,
            },
          ],
        },
        outbounds: [
          { type: "selector", tag: "PROXY", outbounds: ["$nodes"] },
          { type: "direct", tag: "direct" },
        ],
        route: {
          default_domain_resolver: "resolver",
          final: "PROXY",
          rules: [],
        },
      },
    ],
  ] as const) {
    const template = await h.api<{ id: number; revision: number }>(
      A + "/subscribe/template/save",
      1,
      {
        name: "DNS ECH " + format,
        format,
        content,
      },
    );
    await h.api(A + "/subscribe/template/activate", 1, {
      id: template.id,
      revision: template.revision,
      enabled: true,
    });
    const response = await sub(required(format), dns.name);
    assert.equal(response.status, 200);
    const value = await readJson<ClientDocument>(response);
    if (format === "clash")
      assert.equal(
        required(required(required(value.proxies)[0])["ech-opts"])[
          "query-server-name"
        ],
        "dns.example.test",
      );
    else
      assert.equal(
        required(
          required(
            required(required(value.outbounds).find((o) => o.type === "vless"))
              .tls,
          ).ech,
        ).query_server_name,
        "dns.example.test",
      );
  }
  console.log(
    "✓ six VLESS encryption modes keep public/private strings separate; ECH rotation invalidates caches/ETags, copied VLESS keys are independent and unsupported combinations are filtered",
  );

  const before = required(
    await h.one<{ n: number }>("SELECT COUNT(*) AS n FROM v2_server"),
  ).n;
  const bad = [
    make("bad", "shadowsocks", staticSettings),
    make("bad", "socks", staticSettings),
    make("bad", "naive", staticSettings),
    make("bad", "vless", { ...staticSettings, ech_private_key: other.key }),
    make("bad", "vless", { ...staticSettings, ech_private_key: "" }),
    make("bad", "vless", {
      ...staticSettings,
      tls: { ...staticSettings.tls, enabled: false },
    }),
    make("bad", "vless", {
      ...staticSettings,
      tls: { ...staticSettings.tls, insecure: true },
    }),
    make("bad", "vless", {
      ...staticSettings,
      tls: { ...staticSettings.tls, ech: { enabled: true, config: "invalid" } },
    }),
    make("bad", "vless", {
      ...staticSettings,
      tls: {
        ...staticSettings.tls,
        ech: { enabled: true, config: ech.config + "junk" },
      },
    }),
    make("bad", "vless", {
      ...staticSettings,
      tls: {
        ...staticSettings.tls,
        ech: { enabled: true, config: ech.config, key: ech.key },
      },
    }),
    make("bad", "vless", { ech_private_key: ech.key }),
    make("bad", "trojan", {
      tls: { enabled: true },
      encryption: { enabled: true, ...required(pairs[0]).pair },
    }),
    make("bad", "vless", {
      encryption: {
        enabled: true,
        encryption: required(pairs[0]).pair.encryption,
        decryption: required(pairs[1]).pair.decryption,
      },
    }),
    make("bad", "vless", {
      encryption: { enabled: false, ...required(pairs[0]).pair },
    }),
    make("bad", "vless", {
      encryption: {
        enabled: true,
        ...required(pairs[0]).pair,
        decryption: required(pairs[0]).pair.decryption.replace(
          "600s",
          "86401s",
        ),
      },
    }),
    make("bad", "vless", {
      encryption: {
        enabled: true,
        ...required(pairs[0]).pair,
        encryption:
          required(pairs[0]).pair.encryption +
          "." +
          required(pairs[1]).pair.encryption.split(".").at(-1),
      },
    }),
  ];
  for (const value of bad) {
    const response = await h.request(base + "/save", 1, value);
    assert.equal(response.status, 422);
    const error = await response.text();
    assert.ok(
      !error.includes(ech.key) &&
        !error.includes(required(pairs[0]).pair.decryption),
    );
  }
  assert.equal(
    required(await h.one<{ n: number }>("SELECT COUNT(*) AS n FROM v2_server"))
      .n,
    before,
  );
  const publicNodes = await h.api<SubscriptionNode[]>(U + "/server/fetch", 2);
  assert.equal(
    required(publicNodes.find((n) => n.name === chainName)).encryption,
    ordered.encryption,
  );
  assert.ok(!JSON.stringify(publicNodes).includes("decryption"));
  assert.ok(!JSON.stringify(publicNodes).includes("ECH KEYS"));
  assert.deepEqual(await h.api<SubscriptionNode[]>(U + "/server/fetch", 3), []);
  const audit = await h.db.prepare("SELECT detail FROM audit_log").all();
  assert.ok(!JSON.stringify(audit.results).includes("ECH KEYS"));
  assert.ok(
    !JSON.stringify(audit.results).includes(required(pairs[0]).pair.decryption),
  );
  const kv = await h.mf.getKVNamespace("CACHE");
  for (const { name } of (await kv.list()).keys) {
    const content = await kv.get(name, "text");
    assert.ok(
      !required(content).includes("ECH KEYS") &&
        !required(content).includes("decryption"),
    );
  }
  const publicEtag = (await sub("clash", first.name)).headers.get("etag");
  await h.run("UPDATE v2_user SET banned=1 WHERE id=2");
  assert.equal(
    (await sub("clash", first.name, { "if-none-match": publicEtag })).status,
    403,
  );
  console.log(
    "✓ invalid/mismatched/unsupported crypto settings fail before writes; user DTOs, personalized KV and audit contain no server private keys, with group isolation and immediate revocation",
  );
} finally {
  await h.dispose();
}
