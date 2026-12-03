import { readJson } from "./protocol-fixtures.ts";
import type {
  ClashDocument,
  TemplateFixture,
  ClientDocument,
} from "./protocol-fixtures.ts";
import type {
  SubscriptionTemplate,
  SubscriptionNode,
} from "../packages/contracts/src/index.ts";
import { required } from "./test-types.ts";
import type { UserCredential } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { harness, A, U } from "./harness.ts";
import {
  generate_subscription,
  normalize_subscription_template,
  initSync,
} from "../packages/wasm/generated/xboard_wasm.js";

initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const normalize = (format: string, syntax: string, source: string) =>
  JSON.parse(normalize_subscription_template(format, syntax, source));
const yaml = `# Native YAML: this comment is deliberately not persisted.
mode: rule
mixed-port: 7890
allow-lan: false
bind-address: 127.0.0.1
dns:
  enable: true
  listen: 127.0.0.1:1053
  ipv6: false
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  fake-ip-filter: ["*.lan", "+.example.test"]
  fake-ip-filter-mode: blacklist
  default-nameserver: [1.1.1.1]
  nameserver: ["https://1.1.1.1/dns-query"]
  proxy-server-nameserver: [1.0.0.1]
  respect-rules: true
  nameserver-policy:
    "rule-set:local": ["tls://1.1.1.1:853"]
    "+.example.test": "udp://1.1.1.1:53"
  fallback: ["tls://1.1.1.1:853"]
  fallback-filter:
    geoip: false
    ipcidr: [240.0.0.0/4]
  cache-algorithm: lru
tun:
  enable: false
  stack: system
  device: xboard-tun
  auto-route: true
  auto-redirect: false
  auto-detect-interface: true
  strict-route: true
  dns-hijack: ["any:53", "tcp://any:53"]
  route-address: [0.0.0.0/0, "::/0"]
  route-exclude-address: [192.168.0.0/16]
  mtu: 1500
  udp-timeout: 300
proxy-groups:
  - name: PROXY
    type: select
    proxies: [Balanced, Failover, Auto, "$nodes"]
  - name: Balanced
    type: load-balance
    proxies: ["$nodes"]
    strategy: consistent-hashing
    url: https://example.test/check
    interval: 300
    lazy: true
  - name: Failover
    type: fallback
    proxies: ["$nodes"]
    url: https://example.test/check
    interval: 300
    xboard-filter: {include: [premium]}
    xboard-fallback: [DIRECT]
  - name: Auto
    type: url-test
    proxies: ["$nodes"]
    url: https://example.test/check
    interval: 300
    tolerance: 50
rule-providers:
  local:
    type: inline
    behavior: domain
    payload: ["+.example.test"]
rules:
  - RULE-SET,local,DIRECT
  - MATCH,PROXY
`;
const sing: TemplateFixture = {
  log: { level: "warn" },
  dns: {
    servers: [
      { type: "udp", tag: "bootstrap", server: "1.1.1.1", server_port: 53 },
      { type: "tcp", tag: "tcp", server: "1.0.0.1" },
      {
        type: "tls",
        tag: "tls",
        server: "1.1.1.1",
        tls: { enabled: true, server_name: "cloudflare-dns.com" },
      },
      {
        type: "https",
        tag: "secure",
        server: "dns.example.test",
        domain_resolver: "bootstrap",
        detour: "PROXY",
        path: "/dns-query",
        tls: { enabled: true, server_name: "dns.example.test" },
      },
      { type: "local", tag: "local" },
      {
        type: "fakeip",
        tag: "fake",
        inet4_range: "198.18.0.0/15",
        inet6_range: "fc00::/18",
      },
    ],
    strategy: "prefer_ipv4",
    final: "secure",
    disable_cache: false,
    disable_expire: false,
    cache_capacity: 4096,
    reverse_mapping: true,
    rules: [
      {
        domain_suffix: ["example.test"],
        query_type: ["A", "AAAA"],
        action: "route",
        server: "fake",
        rewrite_ttl: 300,
      },
      { domain: ["ads.example.test"], action: "reject" },
      { rule_set: ["local"], action: "route", server: "bootstrap" },
    ],
  },
  inbounds: [
    {
      type: "tun",
      tag: "tun-in",
      interface_name: "xboard-tun",
      address: ["172.19.0.1/30", "fdfe:dcba:9876::1/126"],
      auto_route: true,
      auto_redirect: false,
      strict_route: true,
      dns_mode: "hijack",
      stack: "system",
      route_address: ["0.0.0.0/0", "::/0"],
      route_exclude_address: ["192.168.0.0/16"],
      mtu: 1500,
    },
    { type: "mixed", tag: "mixed-in", listen: "127.0.0.1", listen_port: 7890 },
  ],
  outbounds: [
    { type: "selector", tag: "PROXY", outbounds: ["$nodes", "direct"] },
    { type: "direct", tag: "direct" },
  ],
  route: {
    auto_detect_interface: true,
    default_domain_resolver: "bootstrap",
    rule_set: [
      {
        type: "inline",
        tag: "local",
        rules: [{ domain_suffix: ["example.test"] }],
      },
    ],
    rules: [{ rule_set: ["local"], action: "route", outbound: "direct" }],
    final: "PROXY",
  },
};
const clash = normalize("clash", "yaml", yaml);
assert.equal(clash.dns.enable, true);
assert.equal(clash.tun.enable, false);
assert.deepEqual(Object.keys(clash.dns["nameserver-policy"]), [
  "rule-set:local",
  "+.example.test",
]);
assert.equal(clash["mixed-port"], 7890);
assert.equal(clash["proxy-groups"][1].strategy, "consistent-hashing");
assert.deepEqual(normalize("clash", "json", JSON.stringify(clash)), clash);
assert.deepEqual(normalize("sing_box", "json", JSON.stringify(sing)), sing);
const normalizedText = normalize_subscription_template("clash", "yaml", yaml);
assert.equal(
  normalize_subscription_template("clash", "json", normalizedText),
  normalizedText,
);
const h = await harness(6);
const { api, one, grant, request } = h;
const prefix = A + "/subscribe/template";
try {
  await grant(2);
  for (const [id, name, type, group] of [
    [1, "Hong Kong", "vmess", 1],
    [2, "Tokyo", "trojan", 1],
    [3, "Private", "vmess", 2],
  ] as const) {
    await api(A + "/server/manage/save", 1, {
      name,
      type,
      host: "127.0.0.1",
      port: 31000 + required(id),
      server_port: 31000 + required(id),
      group_ids: [group],
      tags: [id === 1 ? "premium" : "standard"],
      protocol_settings: {
        tls: { enabled: true, server_name: "example.test" },
      },
    });
  }
  const sourceInput = {
    name: "Native YAML DNS/TUN",
    format: "clash",
    syntax: "yaml",
    source: yaml,
  };
  const validated = await api<{ valid: boolean; content: unknown }>(
    prefix + "/validate",
    1,
    sourceInput,
  );
  assert.deepEqual(validated, { valid: true, content: clash });
  let c = await api<SubscriptionTemplate>(prefix + "/save", 1, sourceInput);
  let s = await api<SubscriptionTemplate>(prefix + "/save", 1, {
    name: "Native Sing DNS/TUN",
    format: "sing_box",
    syntax: "json",
    source: JSON.stringify(sing),
  });
  assert.deepEqual(c.content, clash);
  assert.deepEqual(s.content, sing);
  const stored = required(
    await one<{ content: string }>(
      "SELECT content FROM v2_subscribe_templates WHERE id=?",
      c.id,
    ),
  );
  assert.equal(
    required(stored).content,
    normalize_subscription_template("clash", "yaml", yaml),
  );
  assert.ok(!required(stored).content.includes("deliberately not persisted"));
  assert.deepEqual(
    (
      await api<{ valid: boolean; content: unknown }>(prefix + "/validate", 1, {
        name: "Legacy JSON",
        format: "clash",
        content: clash,
      })
    ).content,
    clash,
  );
  await api<{ valid: boolean; content: unknown }>(
    prefix + "/validate",
    2,
    sourceInput,
    403,
  );
  await api<{ valid: boolean; content: unknown }>(
    prefix + "/validate",
    0,
    sourceInput,
    401,
  );
  console.log(
    "✓ native YAML normalization, legacy JSON input and browser/Worker parser parity",
  );

  const auditBefore = required(
    await one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'subscribe.template.%'",
    ),
  ).n;
  const invalid: [string, string, string][] = [
    ["clash", "yaml", yaml + "dns: {enable: false}\n"],
    ["clash", "yaml", yaml.replace("enable: true", "enable: !!bool true")],
    ["clash", "yaml", yaml.replace("nameserver: [", "nameserver: &servers [")],
    ["clash", "yaml", yaml + "extra: *servers\n"],
    ["clash", "yaml", yaml + "<<: {}\n"],
    ["clash", "yaml", yaml + "---\n" + yaml],
    ["clash", "yaml", yaml + "? [complex, key]\n: value\n"],
    ["clash", "yaml", yaml + "__proto__: {}\n"],
    ["clash", "yaml", yaml.replace("enable: true", 'enable: "true"')],
    ["clash", "yaml", yaml.replace("127.0.0.1:1053", "0.0.0.0:53")],
    [
      "clash",
      "yaml",
      yaml.replace(
        "https://1.1.1.1/dns-query",
        "https://user:secret@dns.test/query",
      ),
    ],
    ["clash", "yaml", yaml.replace("rule-set:local", "rule-set:missing")],
    [
      "clash",
      "yaml",
      yaml.replace(
        "auto-detect-interface: true",
        "auto-detect-interface: false",
      ),
    ],
    [
      "clash",
      "yaml",
      yaml.replace("strategy: consistent-hashing", "strategy: unsupported"),
    ],
    ["clash", "yaml", yaml + "secret: not-a-controller-password\n"],
    ["clash", "yaml", yaml + 'extra: "line\\nvalue"\n'],
    ["clash", "yaml", "extra: " + "[".repeat(20000) + "0" + "]".repeat(20000)],
    ["clash", "yaml", yaml + "# " + "界".repeat(22000)],
    ["clash", "json", '{"rules":[],"rules":[]}'],
    ["clash", "json", yaml],
    ["sing_box", "yaml", JSON.stringify(sing)],
  ];
  for (const [format, syntax, source] of invalid) {
    assert.throws(
      () => normalize(format, syntax, source),
      format + " / " + syntax,
    );
    await api(
      prefix + "/save",
      1,
      { name: "Rejected", format, syntax, source },
      422,
    );
  }
  for (const change of [
    (t: TemplateFixture) =>
      (required(required(required(t.dns).servers)[3]).domain_resolver =
        "secure"),
    (t: TemplateFixture) =>
      (required(required(required(t.dns).servers)[3]).detour = "missing"),
    (t: TemplateFixture) =>
      (required(required(required(t.dns).rules)[0]).server = "missing"),
    (t: TemplateFixture) =>
      (required(required(required(t.dns).rules)[0]).domain_suffix = [
        "*.example.test",
      ]),
    (t: TemplateFixture) =>
      (required(required(required(t.dns).rules)[2]).rule_set = ["missing"]),
    (t: TemplateFixture) =>
      (required(required(required(required(t.dns).servers)[3]).tls).insecure =
        true),
    (t: TemplateFixture) =>
      (required(t.route).default_domain_resolver = "fake"),
    (t: TemplateFixture) => delete required(t.route).default_domain_resolver,
    (t: TemplateFixture) => (required(t.route).auto_detect_interface = false),
    (t: TemplateFixture) =>
      (required(required(t.inbounds)[0]).dns_mode = "invented"),
    (t: TemplateFixture) => (required(required(t.inbounds)[0]).mtu = 1),
    (t: TemplateFixture) =>
      required(t.inbounds).push({
        ...required(t.inbounds)[0],
        tag: "second-tun",
      }),
    (t: TemplateFixture) => (required(t.dns).final = "fake"),
    (t: TemplateFixture) => {
      required(required(required(t.dns).servers)[0]).domain_resolver = "secure";
      required(required(required(t.dns).servers)[3]).domain_resolver = "tcp";
    },
  ]) {
    const content = structuredClone(sing);
    change(content);
    assert.throws(() => normalize("sing_box", "json", JSON.stringify(content)));
    await api(
      prefix + "/save",
      1,
      { name: "Rejected", format: "sing_box", content },
      422,
    );
  }
  const wrongProvider = structuredClone(clash);
  wrongProvider["rule-providers"].local = {
    type: "inline",
    behavior: "ipcidr",
    payload: ["192.0.2.0/24"],
  };
  assert.throws(() =>
    normalize("clash", "json", JSON.stringify(wrongProvider)),
  );
  await api(
    prefix + "/save",
    1,
    {
      name: "Invalid DNS rule provider",
      format: "clash",
      content: wrongProvider,
    },
    422,
  );
  await api<SubscriptionTemplate>(
    prefix + "/save",
    1,
    { ...sourceInput, content: clash },
    422,
  );
  await api(
    prefix + "/save",
    1,
    { name: "Missing syntax", format: "clash", source: yaml },
    422,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'subscribe.template.%'",
      ),
    ).n,
    auditBefore,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM v2_subscribe_templates",
      ),
    ).n,
    2,
  );
  console.log(
    "✓ duplicate/tag/alias/merge/bomb/size rejection, DNS graph and TUN validation with no writes on failure",
  );

  const updates = await Promise.all(
    ["YAML update A", "YAML update B"].map((name) =>
      request(prefix + "/save", 1, {
        ...sourceInput,
        id: c.id,
        revision: c.revision,
        name,
      }),
    ),
  );
  assert.deepEqual(updates.map((r) => r.status).sort(), [200, 409]);
  c = await api(prefix + "/fetch?id=" + c.id, 1);
  c = await api<SubscriptionTemplate>(prefix + "/activate", 1, {
    id: c.id,
    revision: c.revision,
    enabled: true,
  });
  s = await api<SubscriptionTemplate>(prefix + "/activate", 1, {
    id: s.id,
    revision: s.revision,
    enabled: true,
  });
  const user = required(
      await one<UserCredential>("SELECT uuid,token FROM v2_user WHERE id=2"),
    ),
    nodes = await api<SubscriptionNode[]>(U + "/server/fetch", 2);
  const generated: Record<string, ClientDocument> = {};
  const subscribe = (format: string, extra = "") =>
    h.mf.dispatchFetch(
      "https://api.test/api/v1/client/subscribe?token=" +
        user.token +
        "&flag=" +
        format +
        extra,
    );
  for (const [format, content] of [
    ["clash", clash],
    ["sing_box", sing],
  ] as const) {
    const response = await subscribe(format);
    assert.equal(response.status, 200);
    const actual = await response.text();
    const expected = JSON.parse(
      generate_subscription(
        JSON.stringify({
          format,
          nodes,
          credential: user.uuid,
          template: content,
        }),
      ),
    );
    assert.equal(actual, expected.content);
    const profile = JSON.parse(actual) as ClientDocument;
    generated[format] = profile;
    assert.deepEqual(profile.dns, content.dns);
    if (format === "clash")
      assert.deepEqual(
        Object.keys(required(required(profile.dns)["nameserver-policy"])),
        Object.keys(clash.dns["nameserver-policy"]),
      );
    assert.deepEqual(
      format === "clash" ? profile.tun : profile.inbounds,
      format === "clash" ? content.tun : content.inbounds,
    );
    assert.ok(
      !actual.includes("Private") &&
        !actual.includes("$nodes") &&
        !actual.includes("xboard-filter"),
    );
    const proxies =
      format === "clash"
        ? profile.proxies
        : required(profile.outbounds).filter((n) =>
            ["vmess", "trojan"].includes(n.type),
          );
    assert.equal(required(proxies).length, 2);
    assert.ok(
      required(proxies).every((n) => (n.uuid ?? n.password) === user.uuid),
    );
  }
  const filtered = await subscribe("clash", "&exclude=premium");
  assert.equal(filtered.status, 200);
  assert.deepEqual(
    required(
      (await readJson<ClashDocument>(filtered))["proxy-groups"].find(
        (g) => g.name === "Failover",
      ),
    ).proxies,
    ["DIRECT"],
  );
  const plain = JSON.parse(
    JSON.parse(
      generate_subscription(
        JSON.stringify({ format: "clash", nodes, credential: user.uuid }),
      ),
    ).content,
  );
  assert.equal(plain.tun, undefined);
  assert.equal(plain.dns, undefined);
  console.log(
    "✓ native options preserved in authenticated subscriptions, safe group expansion and unchanged default networking",
  );

  if (process.argv.includes("--clients")) {
    assert.ok(
      process.env.MIHOMO_BIN && process.env.SING_BOX_BIN,
      "Set official MIHOMO_BIN and SING_BOX_BIN",
    );
    const dir = await mkdtemp(
      join(tmpdir(), "xboard-native-template-clients-"),
    );
    try {
      const checks: [string, ClientDocument, string, string[]][] = [];
      for (const strategy of [
        "consistent-hashing",
        "round-robin",
        "sticky-sessions",
      ]) {
        const profile = structuredClone(required(generated.clash));
        required(required(profile["proxy-groups"])[1]).strategy = strategy;
        checks.push([
          "clash-" + strategy,
          profile,
          process.env.MIHOMO_BIN,
          ["-t", "-f"],
        ]);
      }
      checks.push([
        "sing-box",
        required(generated.sing_box),
        process.env.SING_BOX_BIN,
        ["check", "-c"],
      ]);
      for (const [name, profile, bin, args] of checks) {
        const file = join(dir, name + ".json");
        await writeFile(file, JSON.stringify(profile));
        const result = spawnSync(bin, [...args, file], {
          cwd: dir,
          encoding: "utf8",
          timeout: 20000,
          env: { ...process.env },
        });
        assert.equal(result.status, 0, result.stdout + result.stderr);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    console.log(
      "✓ actual generated DNS/TUN/fallback/load-balance profiles accepted by official Mihomo and Sing-box checks",
    );
  }

  if (process.argv.includes("--browser")) {
    const { runTemplateBrowser } = await import("./admin-template-browser.ts");
    await runTemplateBrowser(["sing_box", "clash"]);
  }
  console.log("Native template tests passed.");
} finally {
  await h.dispose();
}
