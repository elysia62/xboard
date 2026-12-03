import { required } from "./test-types.ts";
import assert from "node:assert/strict";
import {
  nodeConfigSettings,
  nodeConfigCombinationError,
} from "../packages/contracts/src/node-config.ts";
import { serverInput } from "../packages/contracts/src/index.ts";

const defaults = {
  kernel_type: "",
  custom_outbounds: [],
  custom_routes: [],
  cert_config: null,
};
assert.deepEqual(nodeConfigSettings.parse({}), defaults);
const outbound = (tag = "egress", settings = {}) => ({
  tag,
  protocol: "socks",
  settings: { server: "127.0.0.1", server_port: 1080, ...settings },
});
const sing = (extra = {}) => ({
  kernel_type: "singbox",
  custom_outbounds: [outbound()],
  ...extra,
});
const xray = (extra = {}) => ({
  kernel_type: "xray",
  custom_outbounds: [
    {
      tag: "egress",
      protocol: "socks",
      settings: { servers: [{ address: "127.0.0.1", port: 1080 }] },
    },
  ],
  ...extra,
});
const cert =
  "-----BEGIN CERTIFICATE-----\nU2hhcGVPbmx5Tm90QUNlcnRpZmljYXRl\n-----END CERTIFICATE-----";
const key =
  "-----BEGIN PRIVATE KEY-----\nU2hhcGVPbmx5Tm90QXByaXZhdGVLZXk=\n-----END PRIVATE KEY-----";
// These are deliberately only PEM-shaped fixtures: the contract does not claim X509 validation.
const certificates = [
  null,
  { cert_mode: "none" },
  { cert_mode: "self", domain: "cert.example.test" },
  { cert_mode: "self", domain: "2001:db8::1" },
  {
    cert_mode: "file",
    cert_file: "/etc/xboard/cert.pem",
    key_file: "/etc/xboard/key.pem",
  },
  { cert_mode: "content", cert_content: cert, key_content: key },
  {
    cert_mode: "content",
    cert_content: cert + "\n" + cert,
    key_content: key.replaceAll("PRIVATE KEY", "RSA PRIVATE KEY"),
  },
  {
    cert_mode: "http",
    domain: "cert.example.test",
    email: "admin@example.test",
  },
  {
    cert_mode: "http",
    domain: "cert.example.test",
    email: "admin@example.test",
    http_port: 65535,
  },
  ...["CLOUDFLARE_DNS_API_TOKEN", "CF_API_TOKEN", "CLOUDFLARE_API_TOKEN"].map(
    (name) => ({
      cert_mode: "dns",
      domain: "*.example.test",
      email: "admin@example.test",
      dns_provider: "cloudflare",
      dns_env: { [name]: "fixture-token" },
    }),
  ),
];
const valid = [
  {},
  ...certificates.map((cert_config) => ({ cert_config })),
  sing(),
  xray(),
  sing({
    custom_outbounds: [
      outbound("first", { detour: "second" }),
      outbound("second", { detour: "direct" }),
    ],
  }),
  xray({
    custom_outbounds: [{ ...xray().custom_outbounds[0], proxy_tag: "direct" }],
  }),
  sing({
    custom_routes: [
      {
        action: "route",
        domain: ["exact.example.test"],
        domain_suffix: ["example.test"],
        ip_cidr: ["127.0.0.1/32", "::/0"],
        port: [1, 65535],
        port_range: ["1:65535"],
        network: ["tcp", "udp"],
        source_ip_cidr: ["10.0.0.0/8"],
        outbound: "egress",
      },
    ],
  }),
  xray({
    custom_routes: [
      {
        type: "field",
        domain: [
          "exact.example.test",
          "full:exact.example.test",
          "domain:example.test",
        ],
        ip: ["0.0.0.0/0", "2001:db8::1/128"],
        port: "1,443,1000-65535",
        network: "tcp,udp",
        source: ["127.0.0.1"],
        outboundTag: "egress",
      },
    ],
  }),
  {
    kernel_type: "singbox",
    custom_routes: [
      { port: [443], outbound: "direct" },
      { ip_cidr: ["192.0.2.0/24"], outbound: "block" },
    ],
  },
  {
    kernel_type: "xray",
    custom_routes: [{ type: "field", network: "udp", outboundTag: "block" }],
  },
  sing({
    custom_outbounds: Array.from({ length: 64 }, (_, i) => outbound("out" + i)),
  }),
  sing({
    custom_routes: Array.from({ length: 128 }, () => ({
      domain: ["example.test"],
      outbound: "egress",
    })),
  }),
];
const invalid = [
  null,
  [],
  "node",
  true,
  undefined,
  { kernel_type: null },
  { kernel_type: "sing-box" },
  { kernel_type: "Xray" },
  { kernel_type: "unknown" },
  { unknown: "value" },
  { custom_outbounds: null },
  { custom_routes: null },
  { cert_config: {} },
  { custom_outbounds: [outbound()] },
  { custom_routes: [{ outbound: "direct", port: [443] }] },
  sing({
    custom_outbounds: Array.from({ length: 65 }, (_, i) => outbound("out" + i)),
  }),
  sing({
    custom_routes: Array.from({ length: 129 }, () => ({
      domain: ["example.test"],
      outbound: "egress",
    })),
  }),
  sing({ custom_outbounds: [outbound("first"), outbound("FIRST")] }),
  sing({ custom_outbounds: [outbound("first", { detour: "first" })] }),
  sing({
    custom_outbounds: [
      outbound("first", { detour: "second" }),
      outbound("second", { detour: "third" }),
      outbound("third", { detour: "first" }),
    ],
  }),
  sing({ custom_outbounds: [outbound("first", { detour: "missing" })] }),
  sing({
    custom_outbounds: [
      outbound("first", { detour: "SECOND" }),
      outbound("second"),
    ],
  }),
  sing({ custom_outbounds: [outbound("first", { detour: null })] }),
  sing({ custom_outbounds: [{ ...outbound(), proxy_tag: "direct" }] }),
  sing({ custom_outbounds: [{ ...outbound(), settings: {} }] }),
  sing({ custom_outbounds: [{ ...outbound(), settings: [] }] }),
  sing({ custom_outbounds: [{ ...outbound(), settings: null }] }),
  sing({ custom_outbounds: [{ ...outbound(), protocol: "mieru" }] }),
  sing({ custom_outbounds: [{ ...outbound(), streamSettings: {} }] }),
  xray({
    custom_outbounds: [{ ...xray().custom_outbounds[0], proxy_tag: "egress" }],
  }),
  xray({
    custom_outbounds: [{ ...xray().custom_outbounds[0], proxy_tag: "missing" }],
  }),
  xray({
    custom_outbounds: [{ ...xray().custom_outbounds[0], proxy_tag: "BLOCK" }],
  }),
  xray({
    custom_outbounds: [
      { ...xray().custom_outbounds[0], tag: "one", proxy_tag: "two" },
      { ...xray().custom_outbounds[0], tag: "two", proxy_tag: "one" },
    ],
  }),
];
for (const name of [
  "direct",
  "DiReCt",
  "block",
  "dns-out",
  "api",
  "API",
  "",
  "bad name",
  "bad\nname",
  "a".repeat(65),
])
  invalid.push(sing({ custom_outbounds: [outbound(name)] }));
for (const name of ["type", "tag", "protocol", "proxy_tag", "proxyTag"])
  invalid.push(
    sing({ custom_outbounds: [outbound("egress", { [name]: "override" })] }),
  );
for (const name of ["detour", "streamSettings", "mux"])
  invalid.push(
    xray({
      custom_outbounds: [
        { ...xray().custom_outbounds[0], settings: { [name]: {} } },
      ],
    }),
  );
for (const protocol of ["anytls", "tuic", "naive", "hysteria2"])
  invalid.push(
    xray({ custom_outbounds: [{ ...xray().custom_outbounds[0], protocol }] }),
  );
for (const route of [
  {},
  { outbound: "direct" },
  { outbound: "egress", domain: [] },
  { outbound: "missing", domain: ["example.test"] },
  { outbound: "EGRESS", port: [443] },
  { outbound: "egress", domain: ["https://example.test"] },
  { outbound: "egress", domain_suffix: ["*.example.test"] },
  {
    outbound: "egress",
    domain: ["example.test"],
    match: { domain: "example.test" },
  },
  { outbound: "egress", domain: ["example.test"], action: "reject" },
  { outbound: "egress", port: [0] },
  { outbound: "egress", port: [65536] },
  { outbound: "egress", port: [1.5] },
  { outbound: "egress", port: ["443"] },
  { outbound: "egress", port_range: ["0:10"] },
  { outbound: "egress", port_range: ["20:10"] },
  { outbound: "egress", port_range: ["1:65536"] },
  { outbound: "egress", port_range: ["1-2"] },
  { outbound: "egress", network: ["tcp", "tcp"] },
  { outbound: "egress", network: "tcp" },
  { outbound: "egress", ip_cidr: ["10.0.0.0/33"] },
  { outbound: "egress", ip_cidr: ["::1/129"] },
  { outbound: "egress", source_ip_cidr: ["geoip:private"] },
])
  invalid.push(sing({ custom_routes: [route] }));
for (const route of [
  {},
  { type: "field", outboundTag: "direct" },
  { type: "field", domain: [], outboundTag: "direct" },
  { type: "field", domain: ["regexp:.*"], outboundTag: "egress" },
  { type: "field", domain: ["geosite:cn"], outboundTag: "egress" },
  { type: "field", port: 443, outboundTag: "egress" },
  { type: "field", port: "1:2", outboundTag: "egress" },
  { type: "field", port: "20-10", outboundTag: "egress" },
  { type: "field", port: "65536", outboundTag: "egress" },
  { type: "field", network: ["tcp"], outboundTag: "egress" },
  { type: "field", network: "icmp", outboundTag: "egress" },
  { type: "field", ip: ["192.168.1.256"], outboundTag: "egress" },
  { type: "field", source: ["::/129"], outboundTag: "egress" },
  { type: "field", port: "443", outboundTag: "missing" },
  { type: "field", port: "443", outboundTag: "egress", balancerTag: "pool" },
  {
    type: "field",
    domain: ["example.test"],
    outboundTag: "egress",
    action: { type: "direct" },
  },
])
  invalid.push(xray({ custom_routes: [route] }));
const http = {
  cert_mode: "http",
  domain: "cert.example.test",
  email: "admin@example.test",
};
const dns = {
  cert_mode: "dns",
  domain: "cert.example.test",
  email: "admin@example.test",
  dns_provider: "cloudflare",
  dns_env: { CLOUDFLARE_DNS_API_TOKEN: "fixture-token" },
};
for (const cert_config of [
  [],
  "none",
  { mode: "self" },
  { cert_mode: "self-signed", domain: "example.test" },
  { cert_mode: "none", domain: "example.test" },
  { cert_mode: "self" },
  { cert_mode: "self", domain: "*.example.test" },
  { cert_mode: "file", cert_file: "cert.pem", key_file: "/key.pem" },
  { cert_mode: "file", cert_file: "/tmp/../cert.pem", key_file: "/key.pem" },
  { cert_mode: "file", cert_file: "/cert.pem\n", key_file: "/key.pem" },
  { cert_mode: "file", cert_file: "/cert.pem" },
  { cert_mode: "content", cert_content: cert },
  { cert_mode: "content", cert_content: key, key_content: cert },
  {
    cert_mode: "content",
    cert_content: cert.replace("U2hh", "U2!h"),
    key_content: key,
  },
  {
    cert_mode: "content",
    cert_content: cert,
    key_content: key.replaceAll("PRIVATE KEY", "ENCRYPTED PRIVATE KEY"),
  },
  {
    cert_mode: "content",
    cert_content: cert,
    key_content: key.replace("END PRIVATE KEY", "END EC PRIVATE KEY"),
  },
  { cert_mode: "content", cert_content: cert + "\nsecret", key_content: key },
  { cert_mode: "content", cert_content: cert, key_content: key + "\n" + key },
  { ...http, domain: "*.example.test" },
  { ...http, domain: "127.0.0.1" },
  { ...http, email: "not-email" },
  { ...http, http_port: 0 },
  { ...http, http_port: 65536 },
  { ...http, http_port: "80" },
  { ...http, dns_env: { CF_API_TOKEN: "secret" } },
  { ...dns, dns_provider: "cf" },
  { ...dns, dns_provider: "alidns" },
  { ...dns, dns_env: {} },
  { ...dns, dns_env: { CF_API_TOKEN: "" } },
  { ...dns, dns_env: { CF_API_TOKEN: "   " } },
  { ...dns, dns_env: { CF_API_TOKEN: "a", CLOUDFLARE_API_TOKEN: "b" } },
  { ...dns, dns_env: { UNKNOWN_TOKEN: "secret" } },
  { ...dns, dns_env: { CF_API_TOKEN: 123 } },
  { ...dns, http_port: 80 },
])
  invalid.push({ cert_config });
for (const value of valid)
  assert.equal(
    nodeConfigSettings.safeParse(value).success,
    true,
    JSON.stringify(value),
  );
for (const value of invalid)
  assert.equal(
    nodeConfigSettings.safeParse(value).success,
    false,
    JSON.stringify(value),
  );
const parsedHttp = nodeConfigSettings.parse({ cert_config: http }).cert_config;
assert.ok(parsedHttp?.cert_mode === "http");
assert.equal(parsedHttp.http_port, 80);

const budget = nodeConfigSettings.parse(
  sing({ custom_outbounds: [outbound("egress", { payload: "" })] }),
);
required(budget.custom_outbounds[0]).settings.payload = "a".repeat(
  65536 - Buffer.byteLength(JSON.stringify(budget)),
);
assert.equal(Buffer.byteLength(JSON.stringify(budget)), 65536);
assert.equal(nodeConfigSettings.safeParse(budget).success, true);
required(budget.custom_outbounds[0]).settings.payload += "a";
assert.equal(nodeConfigSettings.safeParse(budget).success, false);
required(budget.custom_outbounds[0]).settings.payload = "界".repeat(23000);
assert.ok(JSON.stringify(budget).length < 65536);
assert.equal(nodeConfigSettings.safeParse(budget).success, false);
const nested = (count: number): unknown =>
  count ? { child: nested(count - 1) } : 1;
assert.equal(
  nodeConfigSettings.safeParse(
    sing({ custom_outbounds: [outbound("egress", { nested: nested(4) })] }),
  ).success,
  true,
);
assert.equal(
  nodeConfigSettings.safeParse(
    sing({ custom_outbounds: [outbound("egress", { nested: nested(5) })] }),
  ).success,
  false,
);
for (const value of [
  NaN,
  Infinity,
  2n,
  undefined,
  () => 1,
  new Date(),
  Number.MAX_SAFE_INTEGER + 1,
])
  assert.equal(
    nodeConfigSettings.safeParse(
      sing({ custom_outbounds: [outbound("egress", { value })] }),
    ).success,
    false,
  );
const cycle: { self?: unknown } = {};
cycle.self = cycle;
assert.equal(
  nodeConfigSettings.safeParse(
    sing({ custom_outbounds: [outbound("egress", cycle)] }),
  ).success,
  false,
);
assert.equal(
  nodeConfigSettings.safeParse(
    sing({
      custom_outbounds: [
        outbound("egress", JSON.parse('{"__proto__":{"polluted":true}}')),
      ],
    }),
  ).success,
  false,
);
assert.equal(Reflect.get({}, "polluted"), undefined);
for (const payload of [
  Array(257).fill(0),
  Object.fromEntries(Array.from({ length: 129 }, (_, i) => ["key" + i, i])),
])
  assert.equal(
    nodeConfigSettings.safeParse(
      sing({ custom_outbounds: [outbound("egress", { payload })] }),
    ).success,
    false,
  );

const secret = "private-fixture-secret-never-echo";
for (const value of [
  {
    cert_config: {
      cert_mode: "content",
      cert_content: secret,
      key_content: secret,
    },
  },
  { cert_config: { ...dns, dns_env: { UNKNOWN_TOKEN: secret } } },
  sing({
    custom_outbounds: [outbound("egress", { type: secret, password: secret })],
  }),
]) {
  const result = nodeConfigSettings.safeParse(value);
  assert.equal(result.success, false);
  assert.ok(!JSON.stringify(result.error).includes(secret));
  assert.ok(!result.error.message.includes(secret));
}

const options = {
  type: "vmess",
  tlsEnabled: true,
  reality: false,
  multiplex: false,
  transport: "tcp",
  encryption: false,
};
const combinations: [unknown, Partial<typeof options>, boolean][] = [
  [{}, {}, true],
  [
    { cert_config: { cert_mode: "self", domain: "cert.example.test" } },
    {},
    true,
  ],
  [
    { cert_config: { cert_mode: "self", domain: "cert.example.test" } },
    { tlsEnabled: false },
    false,
  ],
  [
    { cert_config: { cert_mode: "self", domain: "cert.example.test" } },
    { reality: true },
    false,
  ],
  [{ cert_config: { cert_mode: "none" } }, {}, false],
  [{ cert_config: { cert_mode: "none" } }, { tlsEnabled: false }, true],
  [{ cert_config: { cert_mode: "none" } }, { reality: true }, true],
  [{ kernel_type: "xray" }, { multiplex: true }, false],
  [{ kernel_type: "xray" }, { type: "socks" }, false],
  [{ kernel_type: "xray" }, { type: "socks", tlsEnabled: false }, false],
  [{ kernel_type: "xray" }, { type: "http" }, false],
  [{ kernel_type: "xray" }, { type: "http", tlsEnabled: false }, false],
  [{ kernel_type: "singbox" }, { type: "socks" }, false],
  [{ kernel_type: "singbox" }, { type: "socks", tlsEnabled: false }, true],
  [{ kernel_type: "singbox" }, { type: "http" }, true],
  [{}, { type: "socks" }, true],
  [{ kernel_type: "xray" }, { type: "anytls" }, false],
  [{ kernel_type: "xray" }, { type: "tuic" }, false],
  [{ kernel_type: "xray" }, { type: "naive" }, false],
  [{ kernel_type: "singbox" }, { transport: "xhttp" }, false],
  [{ kernel_type: "singbox" }, { encryption: true }, false],
  [{ kernel_type: "xray" }, { transport: "xhttp", encryption: true }, true],
];
for (const [node, patch, allowed] of combinations)
  assert.equal(
    nodeConfigCombinationError(nodeConfigSettings.parse(node), {
      ...options,
      ...patch,
    }) === undefined,
    allowed,
  );
const server = {
  name: "Node configuration",
  type: "vmess",
  host: "node.example.test",
  port: 443,
  server_port: 8443,
  group_ids: [1],
};
assert.deepEqual(serverInput.parse(server).protocol_settings.node, defaults);
assert.equal(
  serverInput.safeParse({
    ...server,
    protocol_settings: {
      node: { cert_config: { cert_mode: "self", domain: "cert.example.test" } },
    },
  }).success,
  false,
);
assert.equal(
  serverInput.safeParse({
    ...server,
    protocol_settings: {
      tls: { enabled: true },
      node: { cert_config: { cert_mode: "self", domain: "cert.example.test" } },
    },
  }).success,
  true,
);
console.log(
  `✓ Node configuration: ${valid.length} accepted / ${invalid.length} rejected inputs, ${combinations.length} protocol combinations, byte/depth/collection budgets, chain cycles, PEM shape and secret-free errors`,
);
