import { required } from "./test-types.ts";
import type { SubscriptionOutput, SingDocument } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  sip003Settings,
  sip003Options,
  parseSip003,
  serverInput,
  protocolSettings,
} from "../packages/contracts/src/index.ts";
import {
  initSync,
  generate_subscription,
} from "../packages/wasm/generated/xboard_wasm.js";
initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const good = {
  enabled: true,
  host: "ws.example.test",
  path: "/ws;a=b",
  tls: true,
  mux: false,
};
for (const field of ["plugin", "plugin_opts", "path", "unsupported"])
  assert.equal(
    protocolSettings.safeParse({ [field]: "must not be discarded" }).success,
    false,
  );
const base = {
  id: 1,
  name: "SS",
  protocol: "shadowsocks",
  host: "127.0.0.1",
  port: 8388,
};
const render = (
  sip003: unknown,
  format = "sing_box",
  fields = {},
): SubscriptionOutput =>
  JSON.parse(
    generate_subscription(
      JSON.stringify({
        credential: "550e8400-e29b-41d4-a716-446655440000",
        format,
        nodes: [{ ...base, ...fields, sip003 }],
      }),
    ),
  );
const cases: unknown[] = [
  {},
  good,
  { ...good, enabled: false },
  null,
  [],
  { ...good, unknown: true },
  JSON.parse('{"enabled":true,"host":"ws.example.test","__proto__":{}}'),
];
for (const field of ["enabled", "tls", "mux"])
  for (const value of [false, true, 0, 1, "true", "false", null])
    cases.push({ ...good, [field]: value });
for (const host of [
  "",
  "localhost",
  "ws.example.test",
  "127.0.0.1",
  "::1",
  "2001:db8::1",
  "::ffff:192.0.2.1",
  "01.2.3.4",
  "999.999.999.999",
  "123",
  "a..b",
  "a.",
  "-a.test",
  "a-.test",
  "a_b.test",
  "[::1]",
  "a:443",
  "https://a.test",
  "中.test",
  "a\ufeff.test",
  "a\r\nb.test",
  "a".repeat(63) + ".test",
  "a".repeat(64) + ".test",
  "a".repeat(254),
  "a.test\n",
  "a.test\r",
  "a.test\r\n",
  "a.test\u2028",
  "a.test\u2029",
  "fe80::1%eth0",
  "fe80::1%25eth0",
])
  cases.push({ ...good, host });
for (const path of [
  "/",
  "/a;=b",
  "/!$&'()*+,;=:@-_.~/",
  "/" + "a".repeat(1023),
  "/" + "a".repeat(1024),
  "",
  "relative",
  "/a?b=c",
  "/a%2Fb",
  "/a#b",
  "/a b",
  "/é",
  "/\ud800",
  "/\ufeff",
  "/a\\b",
  "/a\r\n",
  "/a[1]",
  "/a\0",
  "/ws\n",
  "/ws\r",
  "/ws\u2028",
  "/ws\u2029",
])
  cases.push({ ...good, path });
for (const value of cases) {
  const ts = sip003Settings.safeParse(value);
  let native,
    accepted = true;
  try {
    native = render(value);
  } catch {
    accepted = false;
  }
  assert.equal(accepted, ts.success, JSON.stringify(value));
  if (ts.success && ts.data.enabled) {
    const outbound: import("./protocol-fixtures.ts").ClientProxy | undefined = (
      JSON.parse(required(native).content) as SingDocument
    ).outbounds.find((o) => o.type === "shadowsocks");
    assert.equal(required(outbound).plugin, "v2ray-plugin");
    assert.equal(required(outbound).plugin_opts, sip003Options(ts.data));
  }
}
for (const mode of ["clash", "sing_box", "base64"]) {
  const out = render(good, mode);
  assert.equal(out.count, 1);
  if (mode === "base64") {
    const uri = new URL(Buffer.from(out.content, "base64").toString());
    assert.equal(
      uri.searchParams.get("plugin"),
      "v2ray-plugin;" + sip003Options(good),
    );
  }
}
for (const mode of [
  "surge",
  "quantumult_x",
  "loon",
  "stash",
  "surfboard",
  "shadowrocket",
]) {
  const out = render(good, mode);
  assert.equal(out.count, 0, mode);
  assert.equal(out.warnings.length, 1);
}
for (const protocol of [
  "vmess",
  "vless",
  "trojan",
  "hysteria2",
  "tuic",
  "anytls",
  "naive",
  "socks",
  "http",
]) {
  assert.throws(() =>
    render(good, "clash", { protocol, tls: { enabled: true } }),
  );
  assert.equal(
    serverInput.safeParse({
      name: "not SS",
      type: protocol,
      host: "x.test",
      port: 443,
      server_port: 443,
      group_ids: [1],
      protocol_settings: { sip003: good, tls: { enabled: true } },
    }).success,
    false,
  );
}
assert.deepEqual(
  parseSip003(
    "v2ray-plugin",
    "mode=websocket;host=ws.example.test;path=/ws\\;a\\=b;mux=0;tls",
  ),
  good,
);
assert.deepEqual(parseSip003("v2ray-plugin", ""), {
  enabled: true,
  host: "cloudfront.com",
  path: "/",
  tls: false,
  mux: true,
});
assert.deepEqual(parseSip003(null, null), sip003Settings.parse({}));
for (const [plugin, opts] of [
  ["obfs-local", "obfs=http"],
  ["/bin/v2ray-plugin", ""],
  [null, "tls"],
  ["v2ray-plugin", "tls=false"],
  ["v2ray-plugin", "tls=true"],
  ["v2ray-plugin", "tls="],
  ["v2ray-plugin", "mode=quic"],
  ["v2ray-plugin", "server"],
  ["v2ray-plugin", "cert=/private/key"],
  ["v2ray-plugin", "certRaw=secret"],
  ["v2ray-plugin", "headers=X-Test"],
  ["v2ray-plugin", "mux=2"],
  ["v2ray-plugin", "mux=true"],
  ["v2ray-plugin", "host=a;host=b"],
  ["v2ray-plugin", "path=/a;path=/b"],
  ["v2ray-plugin", "host"],
  ["v2ray-plugin", "path"],
  ["v2ray-plugin", "path=/a\\"],
  ["v2ray-plugin", "path=/a\\x"],
  ["v2ray-plugin", "mode"],
  ["v2ray-plugin", ";;"],
  ["v2ray-plugin", {}],
])
  assert.throws(
    () => parseSip003(plugin, opts),
    `${plugin}:${JSON.stringify(opts)}`,
  );
console.log(
  `✓ ${cases.length} TypeScript/real WASM boundary cases, 9 format capabilities, 9 protocol exclusions and strict SIP003 option parsing`,
);
