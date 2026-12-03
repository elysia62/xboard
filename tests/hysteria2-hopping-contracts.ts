import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  hysteria2Settings,
  serverInput,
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
const base = { name: "Hopping", host: "2001:db8::1", port: 443 };
const render = (
  hysteria2: unknown,
  format = "sing_box",
  protocol = "hysteria2",
) =>
  JSON.parse(
    generate_subscription(
      JSON.stringify({
        credential: "550e8400-e29b-41d4-a716-446655440000",
        format,
        nodes: [
          { ...base, id: 1, protocol, tls: { enabled: true }, hysteria2 },
        ],
      }),
    ),
  );
const cases: unknown[] = [
  {},
  { ports: "" },
  { ports: "65535,1,20000-21000" },
  { ports: "1-65535", hop_interval: 86400 },
  { ports: Array.from({ length: 32 }, (_, i) => i + 1).join(",") },
  null,
  [],
  true,
  { ports: "1,2", unknown: true },
];
for (const ports of [
  "1",
  "1-1",
  "1,1",
  "0,2",
  "01,2",
  "65536,2",
  "2-1",
  "1-5,5-10",
  "1-10,3-4",
  "1,,2",
  "1,",
  ",1",
  "1, 2",
  "1:2",
  "1-2-3",
  "1,2\n",
  "1,2\r",
  "1,2\u2028",
  Array.from({ length: 33 }, (_, i) => i + 1).join(","),
  123,
  false,
  null,
  [1, 2],
])
  cases.push({ ports });
for (const hop_interval of [
  0,
  4,
  5,
  30,
  86400,
  86401,
  -1,
  5.5,
  "30",
  null,
  true,
  Number.MAX_SAFE_INTEGER,
])
  cases.push({ ports: "443,8443", hop_interval });
cases.push({ hop_interval: 5 });
for (const value of cases) {
  const parsed = hysteria2Settings.safeParse(value);
  let accepted = true;
  try {
    render(value);
  } catch {
    accepted = false;
  }
  assert.equal(accepted, parsed.success, JSON.stringify(value));
}
for (const interval of [5, 30, 86400]) {
  const input = { ports: "20000-21000,65535,1", hop_interval: interval };
  const parsed = serverInput.parse({
    ...base,
    type: "hysteria2",
    server_port: 8443,
    group_ids: [1],
    protocol_settings: { tls: { enabled: true }, hysteria2: input },
  });
  assert.equal(parsed.port, 443);
  assert.equal(parsed.server_port, 8443);
  assert.equal(parsed.protocol_settings.hysteria2.ports, "1,20000-21000,65535");
  const sing = JSON.parse(render(input).content).outbounds.find(
    (n: import("./protocol-fixtures.ts").ClientProxy) => n.type === "hysteria2",
  );
  assert.deepEqual(sing.server_ports, ["1:1", "20000:21000", "65535:65535"]);
  assert.equal(sing.hop_interval, `${interval}s`);
  assert.equal(sing.server_port, undefined);
  const clash = JSON.parse(render(input, "clash").content).proxies[0];
  assert.equal(clash.ports, "1,20000-21000,65535");
  assert.equal(clash["hop-interval"], interval);
  const uri = render(input, "base64");
  assert.equal(uri.count, interval === 30 ? 1 : 0);
  if (interval === 30)
    assert.match(
      Buffer.from(uri.content, "base64").toString(),
      /@\[2001:db8::1\]:1,20000-21000,65535\?/,
    );
  for (const format of [
    "stash",
    "shadowrocket",
    "surge",
    "surfboard",
    "quantumult_x",
    "loon",
    "shadowsocks",
  ]) {
    const result = render(input, format);
    assert.equal(result.count, 0, format);
    assert.equal(result.warnings.length, 1, format);
  }
}
for (const type of [
  "vless",
  "vmess",
  "trojan",
  "shadowsocks",
  "tuic",
  "anytls",
  "naive",
  "socks",
  "http",
]) {
  const settings = { ports: "1,2" };
  assert.equal(
    serverInput.safeParse({
      ...base,
      type,
      server_port: 8443,
      group_ids: [1],
      protocol_settings: { hysteria2: settings },
    }).success,
    false,
  );
  assert.throws(() => render(settings, "clash", type));
}
console.log(
  `✓ Hysteria 2 hopping: ${cases.length} TS/WASM validation cases, canonical ranges, format filtering, IPv6 URI and native output`,
);
