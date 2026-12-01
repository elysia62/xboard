import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  serverInput,
  validMieruTrafficPattern,
} from "../packages/contracts/src/index.ts";
import {
  initSync,
  generate_subscription,
} from "../packages/wasm/generated/browser/xboard_wasm.js";
initSync({
  module: await readFile(
    new URL(
      "../packages/wasm/generated/browser/xboard_wasm_bg.wasm",
      import.meta.url,
    ),
  ),
});
const credential = "550e8400-e29b-41d4-a716-446655440000";
const base = {
  name: "Proxy contract",
  host: "proxy.example.test",
  port: 443,
  server_port: 8443,
  group_ids: [1],
};
const render = (type, p, format = "clash") =>
  JSON.parse(
    generate_subscription(
      JSON.stringify({
        format,
        credential,
        nodes: [
          {
            id: 1,
            name: base.name,
            host: base.host,
            port: base.port,
            protocol: type,
            ...Object.fromEntries(
              [
                "tls",
                "transport",
                "flow",
                "cipher",
                "ss2022",
                "sip003",
                "hysteria2",
                "tuic",
                "mieru",
              ]
                .filter((k) => k in p)
                .map((k) => [k, p[k]]),
            ),
            ...(p.encryption?.enabled
              ? { encryption: p.encryption.encryption }
              : {}),
          },
        ],
      }),
    ),
  );
let cases = 0;
const compare = (type, p, expected) => {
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
  if (expected !== undefined)
    assert.equal(accepted, expected, JSON.stringify({ type, p }));
  cases++;
};
const varint = (n) => {
  n = BigInt(n);
  const result = [];
  do {
    let byte = Number(n & 127n);
    n >>= 7n;
    if (n) byte |= 128;
    result.push(byte);
  } while (n);
  return Buffer.from(result);
};
const integer = (field, value) =>
  Buffer.concat([varint(field << 3), varint(value)]);
const message = (field, bytes) =>
  Buffer.concat([varint((field << 3) | 2), varint(bytes.length), bytes]);
const concat = (...parts) => Buffer.concat(parts);
const checkPattern = (bytes, expected = true) => {
  const pattern = bytes.toString("base64");
  assert.equal(
    validMieruTrafficPattern(pattern),
    expected,
    `independent wire fixture ${pattern}`,
  );
  compare("mieru", { mieru: { traffic_pattern: pattern } }, expected);
  if (expected && pattern)
    assert.equal(
      JSON.parse(
        render("mieru", { mieru: { traffic_pattern: pattern } }).content,
      ).proxies[0]["traffic-pattern"],
      pattern,
    );
};
for (const n of [
  0n,
  1n,
  2147483647n,
  18446744071562067968n,
  18446744073709551615n,
])
  checkPattern(integer(1, n));
for (const n of [2147483648n, 4294967295n, 18446744071562067967n])
  checkPattern(integer(1, n), false);
const complex = concat(
  integer(1, 15),
  integer(2, 1),
  message(3, concat(integer(1, 1), integer(2, 100))),
  message(
    4,
    concat(
      integer(1, 3),
      integer(2, 1),
      integer(3, 0),
      integer(4, 12),
      message(5, Buffer.from("00AaFF")),
      message(5, Buffer.alloc(0)),
    ),
  ),
  message(5, concat(integer(1, 255), integer(2, 0))),
  message(6, concat(integer(1, 4), integer(2, 240))),
);
checkPattern(complex);
for (const n of [0, 1, 15, 16, 32, 128, 240])
  checkPattern(message(6, integer(2, n)));
for (const n of [17, 31, 241, 256])
  checkPattern(message(6, integer(2, n)), false);
for (const field of [3, 4, 5, 6]) checkPattern(message(field, Buffer.alloc(0)));
for (const bytes of [
  integer(0, 0),
  integer(7, 1),
  integer(2, 2),
  integer(3, 0),
  message(1, Buffer.alloc(0)),
  concat(integer(1, 1), integer(1, 2)),
  concat(message(3, Buffer.alloc(0)), message(3, Buffer.alloc(0))),
  message(3, integer(2, 101)),
  message(3, integer(1, 2)),
  message(3, integer(3, 1)),
  message(4, integer(1, 4)),
  message(4, integer(2, 2)),
  message(4, integer(3, 13)),
  message(4, integer(4, 13)),
  message(4, concat(integer(3, 12), integer(4, 1))),
  message(4, message(5, Buffer.from("a"))),
  message(4, message(5, Buffer.from("xz"))),
  message(4, message(5, Buffer.from("AA".repeat(13)))),
  message(
    4,
    concat(...Array.from({ length: 65 }, () => message(5, Buffer.from("00")))),
  ),
  message(5, integer(1, 256)),
  message(5, integer(2, 256)),
  message(6, integer(1, 5)),
  Buffer.from([8, 128, 0]),
  Buffer.from([8, ...Array(9).fill(255), 2]),
  Buffer.from([26, 127, 8, 1]),
  Buffer.from([8, 128]),
  Buffer.from([136, 0, 1]),
])
  checkPattern(bytes, false);
checkPattern(
  message(
    4,
    concat(...Array.from({ length: 64 }, () => message(5, Buffer.from("00")))),
  ),
);
for (const bad of ["CAE", "CAF=", "CAE=\n", "***=", "{}", "AA".repeat(2049)]) {
  assert.equal(validMieruTrafficPattern(bad), false);
  compare("mieru", { mieru: { traffic_pattern: bad } }, false);
}
for (let i = 0; i < 256; i++)
  compare(
    "mieru",
    { mieru: { traffic_pattern: Buffer.from([i]).toString("base64") } },
    false,
  );
for (let i = 0; i < 256; i++)
  for (const field of [2, 3, 4, 5, 6]) {
    const pattern = message(field, Buffer.from([8, i])).toString("base64");
    compare("mieru", { mieru: { traffic_pattern: pattern } });
  }
for (const type of ["socks", "http", "mieru"]) {
  compare(type, {}, true);
  for (const kind of ["ws", "grpc", "httpupgrade", "xhttp"])
    compare(type, { transport: { kind } }, false);
  for (const transport of [
    { path: "/drop" },
    { host: "front.example.test" },
    { service_name: "grpc" },
    { mode: "packet-up" },
  ])
    compare(type, { transport }, false);
  for (const tls of [
    { enabled: true, server_name: "proxy.example.test" },
    { enabled: true, insecure: true },
    { enabled: false, server_name: "proxy.example.test" },
    { enabled: false, insecure: true },
    { enabled: true, server_name: "localhost" },
    { enabled: true, server_name: "192.0.2.1" },
    { enabled: true, server_name: "bad,name.example" },
    { enabled: true, alpn: ["h2"] },
    { enabled: true, fingerprint: "chrome" },
    {
      enabled: true,
      ech: { enabled: true, query_server_name: "ech.example.test" },
    },
  ])
    compare(type, { tls });
  compare(type, { flow: "xtls-rprx-vision" }, false);
  compare(
    type,
    { mieru: { transport: "UDP", traffic_pattern: "CAE=" } },
    type === "mieru",
  );
}
for (const mieru of [
  null,
  [],
  ["TCP", "CAE="],
  { transport: "tcp" },
  { traffic_pattern: 15 },
  { transport: "UDP", oops: 1 },
])
  compare("mieru", { mieru }, false);
for (const type of ["vmess", "vless", "shadowsocks"])
  compare(type, { mieru: { traffic_pattern: "CAE=" } }, false);
console.log(
  `✓ ${cases} TS/Rust proxy contracts: full Mieru wire boundaries, canonical encoding, malformed structures, TLS/transport collisions and lossless output`,
);
