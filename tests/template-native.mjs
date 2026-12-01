import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { readFile, mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { harness, A, U } from "./harness.mjs";
import { serveWorker, browserOptions } from "./worker-server.mjs";
import {
  generate_subscription,
  normalize_subscription_template,
  initSync,
} from "../packages/wasm/generated/browser/xboard_wasm.js";

initSync({
  module: await readFile(
    new URL(
      "../packages/wasm/generated/browser/xboard_wasm_bg.wasm",
      import.meta.url,
    ),
  ),
});
const normalize = (format, syntax, source) =>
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
const sing = {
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
const h = await harness(6, {}, { assets: process.argv.includes("--browser") });
const { api, run, one, grant, request } = h;
const prefix = A + "/subscribe/template";
let browser, workerServer;
try {
  await grant(2);
  for (const [id, name, type, group] of [
    [1, "Hong Kong", "vmess", 1],
    [2, "Tokyo", "trojan", 1],
    [3, "Private", "vmess", 2],
  ]) {
    await api(A + "/server/manage/save", 1, {
      id,
      name,
      type,
      host: "127.0.0.1",
      port: 31000 + id,
      server_port: 31000 + id,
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
  const validated = await api(prefix + "/validate", 1, sourceInput);
  assert.deepEqual(validated, { valid: true, content: clash });
  let c = await api(prefix + "/save", 1, sourceInput);
  let s = await api(prefix + "/save", 1, {
    name: "Native Sing DNS/TUN",
    format: "sing_box",
    syntax: "json",
    source: JSON.stringify(sing),
  });
  assert.deepEqual(c.content, clash);
  assert.deepEqual(s.content, sing);
  const stored = await one(
    "SELECT content FROM v2_subscribe_templates WHERE id=?",
    c.id,
  );
  assert.equal(
    stored.content,
    normalize_subscription_template("clash", "yaml", yaml),
  );
  assert.ok(!stored.content.includes("deliberately not persisted"));
  assert.deepEqual(
    (
      await api(prefix + "/validate", 1, {
        name: "Legacy JSON",
        format: "clash",
        content: clash,
      })
    ).content,
    clash,
  );
  await api(prefix + "/validate", 2, sourceInput, 403);
  await api(prefix + "/validate", 0, sourceInput, 401);
  console.log(
    "✓ native YAML normalization, legacy JSON input and browser/Worker parser parity",
  );

  const auditBefore = (
    await one(
      "SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'subscribe.template.%'",
    )
  ).n;
  const invalid = [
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
    (t) => (t.dns.servers[3].domain_resolver = "secure"),
    (t) => (t.dns.servers[3].detour = "missing"),
    (t) => (t.dns.rules[0].server = "missing"),
    (t) => (t.dns.rules[0].domain_suffix = ["*.example.test"]),
    (t) => (t.dns.rules[2].rule_set = ["missing"]),
    (t) => (t.dns.servers[3].tls.insecure = true),
    (t) => (t.route.default_domain_resolver = "fake"),
    (t) => delete t.route.default_domain_resolver,
    (t) => (t.route.auto_detect_interface = false),
    (t) => (t.inbounds[0].dns_mode = "invented"),
    (t) => (t.inbounds[0].mtu = 1),
    (t) => t.inbounds.push({ ...t.inbounds[0], tag: "second-tun" }),
    (t) => (t.dns.final = "fake"),
    (t) => {
      t.dns.servers[0].domain_resolver = "secure";
      t.dns.servers[3].domain_resolver = "tcp";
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
  await api(prefix + "/save", 1, { ...sourceInput, content: clash }, 422);
  await api(
    prefix + "/save",
    1,
    { name: "Missing syntax", format: "clash", source: yaml },
    422,
  );
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'subscribe.template.%'",
      )
    ).n,
    auditBefore,
  );
  assert.equal(
    (await one("SELECT COUNT(*) AS n FROM v2_subscribe_templates")).n,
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
  c = await api(prefix + "/activate", 1, {
    id: c.id,
    revision: c.revision,
    enabled: true,
  });
  s = await api(prefix + "/activate", 1, {
    id: s.id,
    revision: s.revision,
    enabled: true,
  });
  const user = await one("SELECT uuid,token FROM v2_user WHERE id=2"),
    nodes = await api(U + "/server/fetch", 2);
  const generated = {};
  const subscribe = (format, extra = "") =>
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
  ]) {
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
    const profile = JSON.parse(actual);
    generated[format] = profile;
    assert.deepEqual(profile.dns, content.dns);
    if (format === "clash")
      assert.deepEqual(
        Object.keys(profile.dns["nameserver-policy"]),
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
        : profile.outbounds.filter((n) => ["vmess", "trojan"].includes(n.type));
    assert.equal(proxies.length, 2);
    assert.ok(proxies.every((n) => (n.uuid ?? n.password) === user.uuid));
  }
  const filtered = await subscribe("clash", "&exclude=premium");
  assert.equal(filtered.status, 200);
  assert.deepEqual(
    (await filtered.json())["proxy-groups"].find((g) => g.name === "Failover")
      .proxies,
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
      const checks = [];
      for (const strategy of [
        "consistent-hashing",
        "round-robin",
        "sticky-sessions",
      ]) {
        const profile = structuredClone(generated.clash);
        profile["proxy-groups"][1].strategy = strategy;
        checks.push([
          "clash-" + strategy,
          profile,
          process.env.MIHOMO_BIN,
          ["-t", "-f"],
        ]);
      }
      checks.push([
        "sing-box",
        generated.sing_box,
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
    const { chromium, expect } = await import("@playwright/test");
    const errors = [];
    workerServer = await serveWorker({
      worker: () => h.mf,
      allowedOrigin: "https://panel.test",
      onError: (e) => errors.push(String(e)),
    });
    browser = await chromium.launch(browserOptions);
    const context = await browser.newContext();
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === workerServer.origin
        ? route.continue()
        : route.abort(),
    );
    await context.addCookies([
      {
        name: "xboard_session",
        value: h.tokens[0],
        url: workerServer.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    const artifacts = fileURLToPath(
      new URL("../build/template-native-browser/", import.meta.url),
    );
    await mkdir(artifacts, { recursive: true });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(workerServer.origin + "/admin/subscription-templates");
    await page.getByRole("button", { name: "创建模板", exact: true }).click();
    await page.getByLabel("模板名称").fill("Browser native YAML");
    await page.getByLabel("输入语法").selectOption("yaml");
    await page.getByLabel("模板 YAML").fill(yaml + "dns: {}\n");
    await page.getByRole("button", { name: "校验并预览", exact: true }).click();
    await expect(
      page.getByText("Duplicate template mapping key", { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("模板名称")).toBeEnabled();
    await page.getByLabel("模板 YAML").fill(yaml);
    await page.getByRole("button", { name: "校验并预览", exact: true }).click();
    await expect(
      page.getByText("校验通过，已使用两条示例线路生成配置。", { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("模板预览")).toContainText(
      '"consistent-hashing"',
    );
    await expect(page.getByLabel("模板预览")).toContainText('"dns-hijack"');
    await page.locator("dialog").evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.screenshot({
      path: join(artifacts, "native-yaml-editor.png"),
      fullPage: true,
    });
    await page.getByLabel("输入语法").selectOption("json");
    await expect(page.getByLabel("模板 JSON")).toHaveValue(
      JSON.stringify(clash, null, 2),
    );
    await page.getByLabel("输入语法").selectOption("yaml");
    await page.getByLabel("模板 YAML").fill(yaml);
    await page.getByRole("button", { name: "保存模板", exact: true }).click();
    const row = page
      .getByRole("row")
      .filter({ hasText: "Browser native YAML" });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "启用", exact: true }).click();
    await page.getByRole("button", { name: "确认启用", exact: true }).click();
    await expect(row).toContainText("已启用");
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(page.getByLabel("输入语法")).toHaveValue("json");
    await expect(page.getByLabel("模板 JSON")).toHaveValue(
      JSON.stringify(clash, null, 2),
    );
    await page.getByRole("button", { name: "校验并预览", exact: true }).click();
    await expect(page.getByLabel("模板预览")).toContainText('"fake-ip-range"');

    await page.getByLabel("模板预览").scrollIntoViewIfNeeded();
    await page.screenshot({
      path: join(artifacts, "normalized-yaml-preview.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "保存模板", exact: true }).click();
    await expect(row).toBeVisible();
    await page.getByRole("button", { name: "创建模板", exact: true }).click();
    await page.getByLabel("客户端格式").selectOption("sing_box");
    await expect(page.getByLabel("输入语法")).toBeDisabled();
    await page
      .getByRole("button", { name: "载入 DNS / TUN 示例", exact: true })
      .click();
    const sample = JSON.parse(await page.getByLabel("模板 JSON").inputValue());
    assert.equal(sample.inbounds[0].auto_route, false);
    assert.equal(sample.inbounds[0].dns_mode, "disabled");
    await page.getByRole("button", { name: "校验并预览", exact: true }).click();
    await expect(
      page.getByText("校验通过，已使用两条示例线路生成配置。", { exact: true }),
    ).toBeVisible();
    await page.locator("dialog").evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.screenshot({
      path: join(artifacts, "sing-box-network-example.png"),
      fullPage: true,
    });
    const userContext = await browser.newContext();
    await userContext.route("**/*", (route) =>
      new URL(route.request().url()).origin === workerServer.origin
        ? route.continue()
        : route.abort(),
    );
    await userContext.addCookies([
      {
        name: "xboard_session",
        value: h.tokens[1],
        url: workerServer.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    const userPage = await userContext.newPage();
    userPage.on("pageerror", (e) => errors.push(e.message));
    await userPage.goto(workerServer.origin + "/subscription");
    await expect(
      userPage.getByText(/当前模板：Browser native YAML/),
    ).toBeVisible();
    await userPage
      .getByRole("button", { name: "生成预览", exact: true })
      .click();
    await expect(userPage.locator("pre.preview")).toContainText('"dns-hijack"');
    await expect(userPage.locator("pre.preview")).toContainText(
      '"consistent-hashing"',
    );
    assert.deepEqual(errors, []);
    console.log(
      "✓ real browser YAML rejection, native preview, normalization roundtrip, safe network example and user WebWorker parity",
    );
  }
  console.log("Native template tests passed.");
} finally {
  await browser?.close();
  await workerServer?.close();
  await h.dispose();
}
