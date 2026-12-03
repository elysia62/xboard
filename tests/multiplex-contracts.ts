import { required } from "./test-types.ts";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  multiplexSettings,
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
const base = {
  name: "Multiplex 中文",
  host: "node.example.test",
  port: 443,
};
const render = (multiplex: unknown, format = "sing_box", extra = {}) =>
  JSON.parse(
    generate_subscription(
      JSON.stringify({
        credential: "550e8400-e29b-41d4-a716-446655440000",
        format,
        nodes: [
          {
            ...base,
            id: 1,
            protocol: "vmess",
            tls: { enabled: true },
            multiplex,
            ...extra,
          },
        ],
      }),
    ),
  );
const valid: unknown[] = [
  {},
  { enabled: false },
  { enabled: true },
  ...["smux", "yamux", "h2mux"].map((protocol) => ({
    enabled: true,
    protocol,
    padding: true,
  })),
  { enabled: true, max_connections: 1024, min_streams: 65535 },
  { enabled: true, max_streams: 65535 },
  { enabled: true, brutal: { enabled: true, up_mbps: 1, down_mbps: 100000 } },
];
const invalid: unknown[] = [
  null,
  [],
  true,
  "yamux",
  { unknown: true },
  { enabled: null },
  { enabled: 1 },
  { enabled: "true" },
  { protocol: "smux" },
  { padding: true },
  { max_connections: 1 },
  { brutal: { enabled: true, up_mbps: 20, down_mbps: 80 } },
  { enabled: true, protocol: "" },
  { enabled: true, protocol: "h3mux" },
  { enabled: true, padding: 1 },
  { enabled: true, padding: null },
  { enabled: true, min_streams: 1 },
  { enabled: true, max_connections: 1, max_streams: 1 },
  { enabled: true, max_connections: 1, min_streams: 1, max_streams: 1 },
  { enabled: true, brutal: null },
  { enabled: true, brutal: [] },
  { enabled: true, brutal: { unknown: true } },
  { enabled: true, brutal: { enabled: "true" } },
  { enabled: true, brutal: { up_mbps: 20 } },
  { enabled: true, brutal: { enabled: true } },
  { enabled: true, brutal: { enabled: true, up_mbps: 20, down_mbps: 0 } },
];
for (const [field, upper] of [
  ["max_connections", 1024],
  ["min_streams", 65535],
  ["max_streams", 65535],
] as const) {
  for (const value of [-1, required(upper) + 1, 1.5, "1", null, true])
    invalid.push({ enabled: true, [field]: value });
  invalid.push({
    enabled: true,
    [field]: 1,
    brutal: { enabled: true, up_mbps: 20, down_mbps: 80 },
  });
}
for (const field of ["up_mbps", "down_mbps"])
  for (const value of [-1, 0, 100001, 1.5, "20", null, true])
    invalid.push({
      enabled: true,
      brutal: { enabled: true, up_mbps: 20, down_mbps: 80, [field]: value },
    });
for (const [expected, cases] of [
  [true, valid],
  [false, invalid],
] as const) {
  for (const value of required(cases)) {
    assert.equal(
      multiplexSettings.safeParse(value).success,
      expected,
      JSON.stringify(value),
    );
    if (expected) assert.equal(render(value).count, 1, JSON.stringify(value));
    else assert.throws(() => render(value), JSON.stringify(value));
  }
}

for (const protocol of ["vmess", "vless", "trojan"]) {
  for (const muxProtocol of ["smux", "yamux", "h2mux"]) {
    for (const format of ["clash", "sing_box"]) {
      const settings = {
        enabled: true,
        protocol: muxProtocol,
        padding: true,
        max_connections: 4,
        min_streams: 8,
      };
      const result = render(settings, format, { protocol });
      assert.equal(result.count, 1);
      assert.deepEqual(result.warnings, []);
      const config = JSON.parse(result.content);
      const node =
        format === "clash"
          ? config.proxies[0]
          : config.outbounds.find(
              (n: import("./protocol-fixtures.ts").ClientProxy) =>
                n.type === protocol,
            );
      assert.deepEqual(node[format === "clash" ? "smux" : "multiplex"], {
        enabled: true,
        protocol: muxProtocol,
        padding: true,
        [format === "clash" ? "max-connections" : "max_connections"]: 4,
        [format === "clash" ? "min-streams" : "min_streams"]: 8,
      });
      const brutal = JSON.parse(
        render(
          {
            enabled: true,
            protocol: muxProtocol,
            brutal: { enabled: true, up_mbps: 20, down_mbps: 80 },
          },
          format,
          { protocol },
        ).content,
      );
      const outbound =
        format === "clash"
          ? brutal.proxies[0]
          : brutal.outbounds.find(
              (n: import("./protocol-fixtures.ts").ClientProxy) =>
                n.type === protocol,
            );
      assert.deepEqual(outbound[format === "clash" ? "smux" : "multiplex"], {
        enabled: true,
        protocol: muxProtocol,
        padding: false,
        [format === "clash" ? "brutal-opts" : "brutal"]:
          format === "clash"
            ? { enabled: true, up: 20, down: 80 }
            : { enabled: true, up_mbps: 20, down_mbps: 80 },
      });
      const disabled = JSON.parse(render({}, format, { protocol }).content);
      const plain =
        format === "clash"
          ? disabled.proxies[0]
          : disabled.outbounds.find(
              (n: import("./protocol-fixtures.ts").ClientProxy) =>
                n.type === protocol,
            );
      assert.equal(plain[format === "clash" ? "smux" : "multiplex"], undefined);
    }
  }
  for (const format of [
    "base64",
    "stash",
    "shadowrocket",
    "surge",
    "surfboard",
    "quantumult_x",
    "loon",
    "shadowsocks",
  ]) {
    const output = render({ enabled: true, padding: true }, format, {
      protocol,
    });
    assert.equal(output.count, 0, `${protocol}/${format}`);
    assert.equal(output.warnings.length, 1, `${protocol}/${format}`);
    assert.equal(output.content, "");
  }
}

const key = generateKeyPairSync("x25519").privateKey.export({ format: "jwk" });
const encrypted = {
  enabled: true,
  encryption: `mlkem768x25519plus.native.0rtt.${key.x}`,
  decryption: `mlkem768x25519plus.native.300-600s.${key.d}`,
};
const combinations: {
  protocol: string;
  settings: {
    flow?: string;
    encryption?: { enabled: boolean; encryption: string; decryption: string };
  };
  valid: boolean;
  brutal?: boolean;
}[] = [
  ...["vmess", "vless", "trojan"].flatMap((protocol) => [
    { protocol, settings: {}, valid: true },
    {
      protocol,
      settings: { transport: { kind: "ws", path: "/mux" } },
      valid: true,
    },
    {
      protocol,
      settings: { transport: { kind: "grpc", service_name: "mux" } },
      valid: true,
    },
    {
      protocol,
      settings: { transport: { kind: "httpupgrade", path: "/mux" } },
      valid: true,
    },
    {
      protocol,
      settings: { transport: { kind: "xhttp", path: "/mux" } },
      valid: false,
    },
    {
      protocol,
      settings: { transport: { kind: "ws", path: "/mux" } },
      brutal: true,
      valid: false,
    },
  ]),
  ...[
    "shadowsocks",
    "hysteria2",
    "tuic",
    "anytls",
    "naive",
    "socks",
    "http",
  ].map((protocol) => ({ protocol, settings: {}, valid: false })),
  { protocol: "vless", settings: { flow: "xtls-rprx-vision" }, valid: false },
  { protocol: "vless", settings: { encryption: encrypted }, valid: false },
];
for (const c of combinations) {
  const multiplex = {
    enabled: true,
    ...(c.brutal
      ? { brutal: { enabled: true, up_mbps: 20, down_mbps: 80 } }
      : {}),
  };
  const input = {
    ...base,
    type: c.protocol,
    server_port: 8443,
    group_ids: [1],
    protocol_settings: { tls: { enabled: true }, multiplex, ...c.settings },
  };
  assert.equal(
    serverInput.safeParse(input).success,
    c.valid,
    JSON.stringify(c),
  );
  const publicSettings = {
    ...c.settings,
    ...(c.settings.encryption
      ? { encryption: c.settings.encryption.encryption }
      : {}),
  };
  if (c.valid)
    assert.equal(
      render(multiplex, "clash", { protocol: c.protocol, ...publicSettings })
        .count,
      1,
    );
  else
    assert.throws(
      () =>
        render(multiplex, "clash", { protocol: c.protocol, ...publicSettings }),
      JSON.stringify(c),
    );
}
console.log(
  `✓ Multiplex: ${valid.length + invalid.length} strict TS/WASM inputs, ${combinations.length} combinations, native limits/padding/Brutal direction and explicit format filtering`,
);
