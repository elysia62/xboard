import { readJson } from "./protocol-fixtures.ts";
import type { ClashDocument, NodeConfiguration } from "./protocol-fixtures.ts";
import type { SubscriptionNode } from "../packages/contracts/src/index.ts";
import { required } from "./test-types.ts";
import type {
  AdminNode,
  RawSettings,
  UserCredential,
} from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { randomUUID, generateKeyPairSync } from "node:crypto";
import { A, U, harness, nodeEditInput } from "./harness.ts";
const h = await harness(4),
  base = A + "/server/manage",
  pair = generateKeyPairSync("x25519").privateKey.export({ format: "jwk" });
const list = () => h.api<AdminNode[]>(base + "/getNodes?all=1", 1),
  get = async (id: number) => required((await list()).find((n) => n.id === id));
const extra = {
  headers: { "X-Route": "protocol-test" },
  xPaddingBytes: "128-256",
  scMinPostsIntervalMs: 1,
  xmux: { maxConnections: "2" },
};
const input = (type: string, reality = false) => ({
  name: `${type}-${reality ? "Reality" : "TLS"}-XHTTP`,
  type,
  host: "127.0.0.1",
  port: 443,
  server_port: 8443,
  group_ids: [1],
  protocol_settings: {
    tls: {
      enabled: true,
      server_name: "reality.example.test",
      alpn: ["h2"],
      ...(reality
        ? { reality_public_key: pair.x, reality_short_id: "1234" }
        : {}),
    },
    transport: {
      kind: "xhttp",
      path: "/xhttp/",
      host: "reality.example.test",
      mode: "stream-up",
      extra,
    },
    ...(reality
      ? { reality_private_key: pair.d, reality_server_port: 9443 }
      : {}),
  },
});
const update = (n: AdminNode, p: RawSettings, expected = 200) =>
  h.api(
    base + "/save",
    1,
    {
      ...nodeEditInput(n),
      request_id: randomUUID(),
      protocol_settings: p,
    },
    expected,
  );
try {
  await h.grant(2);
  await h.grant(3, { group_id: 2 });
  const token = required(
    await h.one<UserCredential>("SELECT token FROM v2_user WHERE id=2"),
  ).token;
  const sub = (n: AdminNode, flag: string, headers = {}) =>
    h.mf.dispatchFetch(
      `https://api.test/api/v1/client/subscribe?token=${token}&flag=${flag}&filter=${encodeURIComponent(n.name)}`,
      { headers },
    );
  const config = (n: AdminNode, v2 = false, headers = {}) =>
    h.mf.dispatchFetch(
      `https://api.test${v2 ? "/api/v2/server/config" : "/api/v1/server/UniProxy/config"}?node_id=${n.id}&token=${h.nodeToken}`,
      { headers },
    );
  for (const [type, reality] of [
    ["vmess", false],
    ["trojan", false],
    ["vless", true],
    ["trojan", true],
  ] as const) {
    const draft = input(required(type), reality);
    await h.api(base + "/save", 2, draft, 403);
    await h.api(base + "/save", 1, draft);
    let n = required((await list()).find((n) => n.name === draft.name));
    const r = await config(n),
      cfg = await readJson<NodeConfiguration>(r),
      etag = r.headers.get("etag");
    assert.equal(cfg.network, "xhttp");
    assert.deepEqual(cfg.networkSettings.extra, {
      ...extra,
      scMinPostsIntervalMs: "1",
    });
    assert.deepEqual(
      await readJson<NodeConfiguration>(await config(n, true)),
      cfg,
    );
    if (reality) {
      assert.equal(cfg.tls, 2);
      assert.equal(cfg.tls_settings.server_port, 9443);
      assert.equal(cfg.tls_settings.private_key, pair.d);
    }
    const visible = (
      await h.api<SubscriptionNode[]>(U + "/server/fetch", 2)
    ).find((v) => v.id === n.id);
    assert.ok(!JSON.stringify(visible).includes(required(pair.d)));
    assert.equal("reality_server_port" in required(visible), false);
    assert.equal(
      (await h.api<SubscriptionNode[]>(U + "/server/fetch", 3)).length,
      0,
    );
    const raw = await sub(n, "base64"),
      oldSub = raw.headers.get("etag");
    assert.equal(raw.status, 200);
    const text = Buffer.from(await raw.text(), "base64")
      .toString()
      .trim();
    assert.ok(!text.includes(pair.d));
    if (type === "vmess") {
      const p = JSON.parse(Buffer.from(text.slice(8), "base64").toString());
      assert.equal(p.net, "xhttp");
      assert.equal(p.mode, "stream-up");
      assert.equal(JSON.parse(p.extra).headers["X-Route"], "protocol-test");
    } else {
      const p = new URL(text);
      assert.equal(p.searchParams.get("type"), "xhttp");
      assert.equal(p.searchParams.get("security"), reality ? "reality" : "tls");
      if (reality) assert.equal(p.searchParams.get("pbk"), pair.x);
    }
    const clash = await sub(n, "clash");
    assert.equal(clash.status, type === "vless" ? 200 : 422);
    if (clash.status === 200)
      assert.equal(
        required(
          required((await readJson<ClashDocument>(clash)).proxies[0])[
            "reality-opts"
          ],
        )["support-x25519mlkem768"],
        true,
      );
    for (const flag of [
      "sing_box",
      "surge",
      "quantumult_x",
      "stash",
      "loon",
      "surfboard",
      "shadowrocket",
    ])
      assert.equal((await sub(n, flag)).status, 422, flag);
    const original = structuredClone(n.protocol_settings);
    for (const patch of [
      { tls: { ...original.tls, insecure: true } },
      { tls: { ...original.tls, alpn: ["http/1.1"] } },
      { flow: "xtls-rprx-vision" },
    ])
      await update(n, { ...original, ...patch }, 422);
    if (reality) {
      for (const port of [0, 65536, "9443", 1.5])
        await update(n, { ...original, reality_server_port: port }, 422);
      await update(
        n,
        {
          ...original,
          transport: {
            ...original.transport,
            extra: {
              downloadSettings: {
                address: "download.example.test",
                port: 443,
                network: "xhttp",
                security: "tls",
                tlsSettings: { serverName: "download.example.test" },
                xhttpSettings: { path: "/xhttp/" },
              },
            },
          },
        },
        422,
      );
      await update(
        n,
        { ...original, tls: { ...original.tls, server_name: "" } },
        422,
      );
    }
    assert.equal((await get(n.id)).revision, n.revision);
    await update(n, {
      ...original,
      transport: {
        ...original.transport,
        mode: "packet-up",
        path: "/changed/",
      },
    });
    n = await get(n.id);
    assert.equal(
      (await config(n, false, { "if-none-match": etag })).status,
      200,
    );
    assert.equal(
      (await sub(n, "base64", { "if-none-match": oldSub })).status,
      200,
    );
    if (type === "trojan" && reality) {
      await update(n, {
        ...n.protocol_settings,
        transport: { kind: "tcp" },
        tls: { ...n.protocol_settings.tls, alpn: [] },
      });
      n = await get(n.id);
      const clash = await sub(n, "clash");
      assert.equal(clash.status, 200);
      assert.equal(
        required(
          required((await readJson<ClashDocument>(clash)).proxies[0])[
            "reality-opts"
          ],
        )["support-x25519mlkem768"],
        true,
      );
      assert.equal((await sub(n, "sing_box")).status, 422);
    }
  }
  await h.api(base + "/save", 1, input("vmess", true), 422);
  console.log(
    "✓ XHTTP VMess/Trojan and VLESS/Trojan Reality save, V1/V2 transport/target-port projection, private-key isolation, client filtering, invalid-combination atomic refusal and ETag changes",
  );
} finally {
  await h.dispose();
}
