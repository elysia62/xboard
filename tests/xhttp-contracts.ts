// Run with Bun: compare the production TypeScript boundary with actual Rust WASM.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { transportSettings } from "../packages/contracts/src/index.ts";
import {
  initSync,
  generate_subscription,
} from "../packages/wasm/generated/xboard_wasm.js";

initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const download = {
  address: "download.example.test",
  port: 443,
  network: "xhttp",
  security: "tls",
  tlsSettings: { serverName: "download.example.test" },
  xhttpSettings: { path: "/download" },
};
const cases: [string, Record<string, unknown>][] = [];
const add = (label: string, extra: unknown, fields = {}) =>
  cases.push([label, { kind: "xhttp", path: "/up", extra, ...fields }]);
for (const [key, max] of [
  ["xPaddingBytes", 8192],
  ["scMaxEachPostBytes", 4194304],
  ["scMinPostsIntervalMs", 60000],
  ["scStreamUpServerSecs", 3600],
] as const) {
  for (const value of [
    0,
    1,
    max,
    max + 1,
    -1,
    1.5,
    "0",
    "0-0",
    "0-2",
    "1-2",
    "2-1",
    "01",
    " 1",
    "1-2-3",
    "",
    null,
    [],
    true,
  ])
    add(`${key} ${JSON.stringify(value)}`, { [key]: value });
}
for (const key of [
  "maxConcurrency",
  "maxConnections",
  "cMaxReuseTimes",
  "hMaxRequestTimes",
  "hMaxReusableSecs",
  "hKeepAlivePeriod",
])
  for (const value of [
    -2,
    -1,
    0,
    1,
    1024,
    1025,
    3600,
    3601,
    86400,
    86401,
    1000000,
    1000001,
    "0-2",
    "1",
    null,
  ])
    add(`xmux ${key} ${JSON.stringify(value)}`, { xmux: { [key]: value } });
for (const name of [
  "X-Route",
  "Host",
  "host",
  "CONNECTION",
  "Referer",
  "Cookie",
  "Accept-Encoding",
  "Content-Type",
  "X-Padding",
  "x-session",
  "__proto__",
  "__PROTO__",
  "bad key",
  "",
  "X-" + "a".repeat(63),
])
  add(`header key ${name}`, { headers: Object.fromEntries([[name, "value"]]) });
for (const value of [
  "",
  "route",
  "a\r\nInjection: invalid",
  "\t",
  "\u007f",
  "路",
  "a".repeat(512),
  "a".repeat(513),
])
  add(`header value ${JSON.stringify(value).slice(0, 32)}`, {
    headers: { "X-Route": value },
  });
add("duplicate headers", { headers: { "X-Route": "a", "x-route": "b" } });
add("max headers", {
  headers: Object.fromEntries(
    Array.from({ length: 17 }, (_, i) => ["X-" + i, "a"]),
  ),
});
add("xmux conflicting", { xmux: { maxConnections: 1, maxConcurrency: "0-1" } });
add("unknown extra", { undocumented: true });
add("null extra", null);
add("download default", { downloadSettings: download });
add("download insecure rejected", {
  downloadSettings: {
    ...download,
    tlsSettings: { ...download.tlsSettings, allowInsecure: true },
  },
});
for (const fingerprint of ["", "chrome", "firefox", "qq", "unsafe", "none"])
  for (const alpn of [[], ["h2"], ["http/1.1"], ["h2", "http/1.1"]])
    add(`download fingerprint ${fingerprint} ALPN ${alpn}`, {
      downloadSettings: {
        ...download,
        tlsSettings: { ...download.tlsSettings, fingerprint, alpn },
      },
    });
add("download raw", {
  downloadSettings: { ...download, security: "none", tlsSettings: undefined },
});
add("download mismatched TLS", {
  downloadSettings: { ...download, security: "none" },
});
add("download missing TLS", {
  downloadSettings: { ...download, tlsSettings: undefined },
});
add("download private key", {
  downloadSettings: {
    ...download,
    tlsSettings: { ...download.tlsSettings, privateKey: "secret" },
  },
});
add("download recursive", {
  downloadSettings: {
    ...download,
    xhttpSettings: { path: "/", downloadSettings: download },
  },
});
for (const value of [
  "127.0.0.1",
  "::1",
  "::ffff:127.0.0.1",
  "localhost",
  "dns.example.test",
  "[::1]",
  "https://example.test",
  "example..test",
  "01.2.3.4",
  "123",
  "_dns.test",
  "bad\\host",
  "例子.test",
  "a".repeat(64) + ".test",
  "",
])
  add(`download address ${value}`, {
    downloadSettings: { ...download, address: value },
  });
for (const value of [
  "/",
  "/路径/😀",
  "/one?two=3",
  "/#fragment",
  "/bad\ufeff",
  "/bad\u0085",
  "/bad\u0000",
  "/bad\ud800",
  "/bad\udc00",
  "/" + "路".repeat(682),
  "/" + "路".repeat(683),
]) {
  add(`upload path ${JSON.stringify(value).slice(0, 30)}`, {}, { path: value });
  add(`download path ${JSON.stringify(value).slice(0, 30)}`, {
    downloadSettings: { ...download, xhttpSettings: { path: value } },
  });
}
add(
  "stream-one download",
  { downloadSettings: download },
  { mode: "stream-one" },
);
add("non-XHTTP extra", { xPaddingBytes: 128 }, { kind: "ws" });

const mismatches = [];
for (const [label, input] of cases) {
  // JSON is the actual API/Worker boundary; omit undefined properties consistently.
  const transport = JSON.parse(JSON.stringify(input));
  const parsed = transportSettings.safeParse(transport);
  let result, error;
  try {
    result = JSON.parse(
      generate_subscription(
        JSON.stringify({
          format: "base64",
          credential: "550e8400-e29b-41d4-a716-446655440000",
          nodes: [
            {
              id: 1,
              name: "XHTTP parity",
              protocol: "vless",
              host: "upload.example.test",
              port: 443,
              tls: { enabled: true, server_name: "upload.example.test" },
              transport,
            },
          ],
        }),
      ),
    );
  } catch (caught) {
    error = caught;
  }
  if (parsed.success !== !error) {
    mismatches.push({ label, typescript: parsed.success, wasm: !error });
    continue;
  }
  if (parsed.success) {
    const uri = new URL(
      Buffer.from(result.content, "base64").toString().trim(),
    );
    assert.deepEqual(
      JSON.parse(uri.searchParams.get("extra") ?? "{}"),
      parsed.data.extra,
      label + " normalization",
    );
  }
}
assert.deepEqual(
  mismatches,
  [],
  "TypeScript and WASM must agree on accepted inputs",
);
console.log(
  `✓ ${cases.length} cross-language XHTTP boundary cases agree on rejection and canonical URI values`,
);
