import { required } from "./test-types.ts";
import type { RawSettings } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { generateKeyPairSync } from "node:crypto";
import { serverInput } from "../packages/contracts/src/index.ts";
import {
  initSync,
  generate_subscription,
} from "../packages/wasm/generated/xboard_wasm.js";
initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const pair = generateKeyPairSync("x25519").privateKey.export({ format: "jwk" });
const base = {
  name: "Matrix",
  host: "127.0.0.1",
  port: 443,
  server_port: 8443,
  group_ids: [1],
};
const render = (type: string, p: RawSettings, format = "base64") =>
  JSON.parse(
    generate_subscription(
      JSON.stringify({
        format,
        credential: "550e8400-e29b-41d4-a716-446655440000",
        nodes: [
          {
            id: 1,
            name: base.name,
            host: base.host,
            port: base.port,
            protocol: type,
            tls: p.tls,
            transport: p.transport,
            flow: p.flow ?? "",
          },
        ],
      }),
    ),
  );
let cases = 0;
const compare = (type: string, p: RawSettings) => {
  const parsed = serverInput.safeParse({ ...base, type, protocol_settings: p });
  let accepted = true;
  try {
    render(type, p);
  } catch {
    accepted = false;
  }
  assert.equal(
    accepted,
    parsed.success,
    JSON.stringify({ type, p, issues: parsed.error?.issues }),
  );
  cases++;
};
for (const type of [
  "vmess",
  "vless",
  "trojan",
  "shadowsocks",
  "hysteria2",
  "tuic",
  "anytls",
  "naive",
  "socks",
  "http",
])
  for (const kind of ["tcp", "xhttp", "ws", "grpc", "httpupgrade"])
    for (const security of ["none", "tls", "reality"]) {
      const p = {
        tls: {
          enabled: security !== "none",
          server_name: "reality.example.test",
          ...(security === "reality"
            ? { reality_public_key: pair.x, reality_short_id: "12" }
            : {}),
        },
        transport: { kind, path: "/proxy/" },
        ...(security === "reality" ? { reality_private_key: pair.d } : {}),
      };
      compare(type, p);
    }
for (const type of ["vless", "trojan"]) {
  const p = {
    tls: {
      enabled: true,
      server_name: "reality.example.test",
      reality_public_key: pair.x,
      reality_short_id: "12",
    },
    reality_private_key: pair.d,
    transport: { kind: "xhttp", path: "/proxy/" },
  };
  for (const mode of ["auto", "packet-up", "stream-up", "stream-one"]) {
    compare(type, { ...p, transport: { ...p.transport, mode } });
    assert.equal(render(type, p, "clash").count, type === "vless" ? 1 : 0);
  }
  for (const change of [
    { alpn: ["h3"] },
    { alpn: ["http/1.1"] },
    { insecure: true },
    { server_name: "localhost" },
    { server_name: "bad.example\n" },
    { server_name: "192.0.2.1" },
    { server_name: "" },
    { server_name: "reality.example.test" },
  ])
    compare(type, { ...p, tls: { ...p.tls, ...change } });
  compare(type, { ...p, flow: "xtls-rprx-vision" });
  compare(type, {
    ...p,
    transport: {
      ...p.transport,
      extra: {
        downloadSettings: {
          network: "xhttp",
          address: "download.example.test",
          port: 443,
          security: "tls",
          tlsSettings: { serverName: "download.example.test" },
          xhttpSettings: { path: "/proxy/" },
        },
      },
    },
  });
  for (const format of [
    "sing_box",
    "surge",
    "quantumult_x",
    "loon",
    "stash",
    "surfboard",
    "shadowrocket",
  ])
    assert.equal(render(type, p, format).count, 0);
}
for (const type of ["vmess", "trojan"]) {
  for (const mode of ["auto", "packet-up", "stream-up", "stream-one"]) {
    const p = {
      tls: { enabled: true, server_name: "tls.example.test" },
      transport: {
        kind: "xhttp",
        path: "/upload?key=one%26two",
        mode,
        extra: {
          headers: { "X-Route": "preserved" },
          xPaddingBytes: 128,
          xmux: { maxConnections: 2 },
        },
      },
    };
    compare(type, p);
    const out = render(type, p);
    assert.equal(out.count, 1);
    const text = Buffer.from(out.content, "base64").toString().trim();
    let extra;
    if (type === "vmess") {
      const payload = JSON.parse(
        Buffer.from(text.slice(8), "base64").toString(),
      );
      assert.equal(payload.type, "xhttp");
      assert.equal(payload.mode, mode);
      assert.equal(payload.path, p.transport.path);
      extra = JSON.parse(payload.extra);
    } else {
      const uri = new URL(text);
      assert.equal(uri.searchParams.get("type"), "xhttp");
      assert.equal(uri.searchParams.get("mode"), mode);
      assert.equal(uri.searchParams.get("path"), p.transport.path);
      extra = JSON.parse(required(uri.searchParams.get("extra")));
    }
    assert.deepEqual(extra.headers, p.transport.extra.headers);
    assert.equal(extra.xPaddingBytes, "128");
    assert.equal(extra.xmux.maxConnections, "2");
  }
  for (const patch of [
    { alpn: ["h3"] },
    { alpn: ["http/1.1"] },
    { insecure: true },
    { ech: { enabled: true, query_server_name: "public.example.test" } },
  ])
    compare(type, {
      tls: { enabled: true, server_name: "tls.example.test", ...patch },
      transport: { kind: "xhttp" },
    });
}
for (const value of [0, 65536, -1, 1.1, "443", null])
  assert.equal(
    serverInput.safeParse({
      ...base,
      type: "vless",
      protocol_settings: { reality_server_port: value },
    }).success,
    false,
  );
assert.equal(
  serverInput.safeParse({
    ...base,
    type: "vless",
    protocol_settings: { reality_server_port: 8443 },
  }).success,
  false,
);
console.log(
  `✓ ${cases} API/Rust protocol/security/transport boundaries; VMess mode/extra URI, Trojan/VLESS Reality capabilities, Vision/download/ALPN/ECH exclusions and server-only target port validation`,
);
