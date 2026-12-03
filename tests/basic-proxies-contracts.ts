import type { RawSettings } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
const credential = "550e8400-e29b-41d4-a716-446655440000";
const base = {
  name: "Proxy contract",
  host: "proxy.example.test",
  port: 443,
  server_port: 8443,
  group_ids: [1],
};
const render = (type: string, p: RawSettings, format = "clash") =>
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
            ...((p.encryption as { enabled?: boolean } | undefined)?.enabled
              ? {
                  encryption: (p.encryption as { encryption: string })
                    .encryption,
                }
              : {}),
          },
        ],
      }),
    ),
  );
let cases = 0;
const compare = (type: string, p: RawSettings, expected?: boolean) => {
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
for (const type of ["socks", "http"]) {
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
  compare(type, { tuic: { congestion_control: "cubic" } }, false);
  compare(type, { mieru: {} }, false);
}
for (const type of ["mieru", "hysteria", "socks5"]) compare(type, {}, false);
console.log(
  `✓ ${cases} SOCKS5/HTTP TS/Rust contracts: TLS, native transport, removed protocols and unknown settings`,
);
