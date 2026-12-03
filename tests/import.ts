type PlanFixtureRow = {
  id: number;
  group_id: number;
  name: string;
  content: string;
  tags: string;
  transfer_enable: number;
  speed_limit: number;
  device_limit: number;
  renew: number;
  sort: number;
  created_at: number;
  updated_at: number;
  reset_policy: string;
  capacity_limit: number | null;
};
type UserFixtureRow = {
  id: number;
  email: string;
  remarks: string;
  telegram_id: number | null;
  password: string;
  uuid: string;
  token: string;
  plan_id: number | null;
  group_id: number | null;
  transfer_enable: number;
  u: number;
  d: number;
  expired_at: number | null;
  next_reset_at: number | null;
  reset_day: number | null;
  speed_limit: number;
  device_limit: number;
  banned: number;
  is_admin: number;
  config_version: number;
  traffic_epoch: number;
  created_at: number;
  updated_at: number;
  service_started_at: number | null;
  service_generation: number;
  reset_policy: string;
  reset_month: number | null;
  reset_retry_at: number;
  reset_error_code: string | null;
  archived_at: number | null;
};
import { setFixture, deleteFixture, appendFixture } from "./raw-fixture.ts";
import { required } from "./test-types.ts";
import { upstreamAnyTlsPadding } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { randomUUID, generateKeyPairSync, createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { installSchema, statements } from "./sql.ts";

const realityPair = generateKeyPairSync("x25519").privateKey.export({
  format: "jwk",
});
// Independent Node fixture, using the ECHConfigList/ECH KEYS wire structures.
const echPair = generateKeyPairSync("x25519").privateKey.export({
  format: "jwk",
});
const u16 = (value: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(value);
  return b;
};
const echName = Buffer.from("outer.example.test"),
  echContents = Buffer.concat([
    Buffer.from([19]),
    u16(32),
    u16(32),
    Buffer.from(required(echPair.x), "base64url"),
    u16(8),
    u16(1),
    u16(1),
    u16(1),
    u16(3),
    Buffer.from([0, echName.length]),
    echName,
    u16(0),
  ]),
  echConfig = Buffer.concat([
    u16(0xfe0d),
    u16(echContents.length),
    echContents,
  ]),
  echBase64 = Buffer.concat([u16(echConfig.length), echConfig]).toString(
    "base64",
  ),
  echKeyData = Buffer.concat([
    u16(32),
    Buffer.from(required(echPair.d), "base64url"),
    u16(echConfig.length),
    echConfig,
  ]).toString("base64"),
  echKey =
    "-----BEGIN ECH KEYS-----\n" +
    required(echKeyData.match(/.{1,64}/g)).join("\n") +
    "\n-----END ECH KEYS-----";
const vlessChain = Array.from({ length: 8 }, (_, index) => {
  if (index % 2 === 0)
    return generateKeyPairSync("x25519").privateKey.export({ format: "jwk" });
  const key = (
    generateKeyPairSync as unknown as (type: "ml-kem-768") => {
      privateKey: import("node:crypto").KeyObject;
    }
  )("ml-kem-768").privateKey;
  const { pub, priv } = (
    key.export as unknown as (options: { format: "jwk" }) => {
      pub: string;
      priv: string;
    }
  )({ format: "jwk" });
  return { x: pub, d: priv };
});
const encryptedPair = {
  enabled: true,
  encryption: [
    "mlkem768x25519plus.native.0rtt",
    "100-35-80",
    "100-1-5",
    ...vlessChain.map((key) => key.x),
  ].join("."),
  decryption: [
    "mlkem768x25519plus.native.300-600s",
    "100-160-320",
    ...vlessChain.map((key) => key.d),
  ].join("."),
};
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temporary = await mkdtemp(join(tmpdir(), "xboard-import-test-"));
const persist = join(temporary, "wrangler-state");
const fixturePassword = spawnSync(
  "bun",
  [
    "-e",
    "require('node:fs').writeSync(1,Bun.password.hashSync('legacy123',{algorithm:'bcrypt',cost:4}).replace('$2b$','$2y$'))",
  ],
  { encoding: "utf8", cwd: root },
);
assert.equal(fixturePassword.status, 0, fixturePassword.stderr);
const fixture = {
  format: "xboard-export-v1",
  currency: "cny",
  exported_at: 1_800_000_000,
  units: {
    plan_transfer_enable: "GiB",
    user_traffic: "bytes",
    money: "minor",
    timestamps: "unix_seconds",
  },
  default_reset_traffic_method: 1,
  source_timezone: "UTC",
  groups: [{ id: 4, name: "迁移用户组" }],
  plans: [
    {
      id: 7,
      group_id: 4,
      name: "旧月付",
      content: "A quote: ' safely stays data",
      tags: JSON.stringify(["专线", "标准"]),
      transfer_enable: "100.5",
      month_price: "1200",
      year_price: 12000,
      reset_traffic_method: 1,
      speed_limit: 100,
      device_limit: 3,
      capacity_limit: "1",
    },
    {
      id: 8,
      group_id: 4,
      name: "新版一次性",
      transfer_enable: 20,
      prices: JSON.stringify({ onetime: 9000, reset_traffic: 500 }),
      reset_traffic_method: 2,
      capacity_limit: 0,
    },
  ],
  users: [
    {
      id: 12,
      email: "Legacy@Example.test",
      password: fixturePassword.stdout,
      password_algo: null,
      password_salt: null,
      uuid: "bada7834-0e0c-44ca-b451-37719c4a5a83",
      token: "a".repeat(32),
      invite_user_id: 15,
      plan_id: 7,
      group_id: 4,
      transfer_enable: 107_911_053_312,
      u: 1234,
      d: 5678,
      balance: 100_000_123,
      commission_balance: 4567,
      expired_at: 1_850_000_000,
      next_reset_at: 1_802_000_000,
      last_reset_at: 1_799_408_000,
      speed_limit: 100,
      device_limit: 3,
      is_admin: false,
    },
    {
      id: 15,
      email: "other@example.test",
      password: fixturePassword.stdout,
      uuid: "459062e6-297e-4508-bc36-b774ad3ecff2",
      token: "b".repeat(64),
      plan_id: 8,
      group_id: 4,
      transfer_enable: 20 * 1073741824,
      balance: 0,
      commission_balance: 0,
      expired_at: null,
      next_reset_at: null,
      banned: true,
    },
  ],
  servers: [
    {
      id: 21,
      code: "沪-edge_01",
      type: "vmess",
      name: "VMess WS",
      host: "vmess.example.test",
      port: "443",
      server_port: 443,
      group_ids: "[4]",
      tags: ["migrated"],
      rate: "1.25",
      protocol_settings: {
        tls: 1,
        tls_settings: { server_name: "vmess.example.test" },
        network: "ws",
        network_settings: {
          path: "/ws",
          headers: { Host: "vmess.example.test" },
        },
      },
    },
    {
      id: 22,
      type: "vless",
      name: "VLESS Reality",
      host: "reality.example.test",
      port: 443,
      group_ids: [4],
      protocol_settings: {
        tls: 2,
        flow: "xtls-rprx-vision",
        reality_settings: {
          server_name: "example.test",
          public_key: realityPair.x,
          private_key: realityPair.d,
          short_id: "abcd",
        },
        network: "tcp",
      },
    },
    {
      id: 23,
      type: "trojan",
      name: "Trojan",
      host: "trojan.example.test",
      port: 443,
      group_ids: [4],
      protocol_settings: {
        tls: 1,
        tls_settings: { server_name: "trojan.example.test" },
      },
    },
    {
      id: 24,
      type: "shadowsocks",
      name: "SS",
      host: "ss.example.test",
      port: 8388,
      group_ids: [4],
      protocol_settings: { cipher: "aes-256-gcm" },
    },
    {
      id: 25,
      type: "hysteria",
      name: "Hy2",
      host: "hy.example.test",
      port: 443,
      group_ids: [4],
      protocol_settings: {
        version: 2,
        tls: { server_name: "hy.example.test" },
        obfs: { open: false },
      },
    },
    {
      id: 26,
      type: "tuic",
      name: "TUIC",
      host: "tuic.example.test",
      port: 443,
      group_ids: [4],
      protocol_settings: {
        version: 5,
        alpn: ["h3"],
        tls: { server_name: "tuic.example.test" },
      },
    },
  ],
};
let sequence = 0,
  mf;
async function generate(
  value: unknown = fixture,
  extra: string[] = [],
  expectSuccess = true,
) {
  const name = "case-" + ++sequence,
    source = join(temporary, name + ".json"),
    out = join(temporary, name);
  await writeFile(source, JSON.stringify(value), { mode: 0o600 });
  const child = spawnSync(
    "bun",
    [
      "run",
      "scripts/import-xboard.ts",
      "--input",
      source,
      "--out",
      out,
      ...extra,
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    },
  );
  assert.equal(
    child.status === 0,
    expectSuccess,
    child.stdout + "\n" + child.stderr,
  );
  return {
    out,
    source,
    stdout: child.stdout,
    stderr: child.stderr,
    report: JSON.parse(await readFile(join(out, "report.json"), "utf8")) as {
      apply_status: string;
      node_intervals: {
        server_push_interval: number;
        server_pull_interval: number;
      };
      source_units: Record<string, string>;
      password_reset_user_ids: number[];
      issues: {
        severity: string;
        code: string;
        path: string;
        message: string;
      }[];
      counts: { excluded_fields: Record<string, number> } & Record<
        string,
        unknown
      >;
    },
  };
}
function wrangler(args: string[], expected = 0) {
  const r = spawnSync(
    "bun",
    [
      "x",
      "wrangler",
      "d1",
      ...args,
      "--local",
      "--config",
      "apps/api/wrangler.jsonc",
      "--persist-to",
      persist,
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    },
  );
  assert.equal(r.status, expected, r.stdout + "\n" + r.stderr);
  return r;
}
try {
  const quotaFixture = structuredClone(fixture);
  Object.assign(quotaFixture.servers[0]!, {
    transfer_enable: 1000,
    u: 400,
    d: 600,
  });
  const quotaImport = await generate(quotaFixture);
  const quotaSql = await readFile(join(quotaImport.out, "import.sql"), "utf8");
  assert.ok(quotaSql.includes("INSERT INTO node_traffic"));
  // Invalid limits/counters must never be discarded by allow-unmapped.
  for (const fields of [
    { transfer_enable: -1 },
    { transfer_enable: Number.MAX_SAFE_INTEGER + 1 },
    { u: -1 },
    { d: 0.5 },
  ]) {
    const invalid = structuredClone(quotaFixture);
    Object.assign(invalid.servers[0]!, fields);
    const result = await generate(invalid, ["--allow-unmapped"], false);
    assert.ok(result.report.issues.some((issue) => issue.severity === "error"));
  }
  for (const name of ["X", "旧 组", " 不允许", "界".repeat(51)]) {
    const invalid = structuredClone(fixture);
    required(invalid.groups[0]).name = name;
    const rejected = await generate(invalid, ["--allow-unmapped"], false);
    assert.ok(
      rejected.report.issues.some((issue) =>
        issue.message.includes("$.groups[0].name"),
      ),
    );
    await assert.rejects(stat(join(rejected.out, "import.sql")), {
      code: "ENOENT",
    });
  }
  const duplicateCode = structuredClone(fixture);
  appendFixture(duplicateCode, ["servers"], {
    ...duplicateCode.servers[0]!,
    id: 27,
  });
  const duplicate = await generate(duplicateCode, ["--allow-unmapped"], false);
  assert.ok(
    duplicate.report.issues.some((issue) =>
      issue.message.includes("duplicate code for this protocol"),
    ),
  );
  await assert.rejects(stat(join(duplicate.out, "import.sql")), {
    code: "ENOENT",
  });
  const dry = await generate();
  assert.equal(dry.report.apply_status, "dry_run");
  assert.deepEqual(dry.report.node_intervals, {
    server_push_interval: 120,
    server_pull_interval: 120,
  });
  assert.deepEqual(dry.report.issues, []);
  assert.deepEqual(dry.report.source_units, {
    plan_transfer_enable: "GiB",
    user_traffic: "bytes",
    timestamps: "unix_seconds",
  });
  assert.equal(dry.report.counts.users, 2);
  assert.equal(dry.report.counts.servers, 6);
  assert.equal(required(dry.report.counts.excluded_fields).balance, 2);
  assert.equal(required(dry.report.counts.excluded_fields).invite_user_id, 1);
  assert.equal((await stat(dry.out)).mode & 0o777, 0o700);
  assert.equal((await stat(join(dry.out, "import.sql"))).mode & 0o777, 0o600);
  assert.equal((await stat(join(dry.out, "report.json"))).mode & 0o777, 0o600);
  await assert.rejects(stat(persist));
  const sql = await readFile(join(dry.out, "import.sql"), "utf8");
  assert.ok(sql.includes("'' safely stays data"));
  assert.ok(!dry.stdout.includes(fixturePassword.stdout));
  assert.ok(!JSON.stringify(dry.report).includes(fixturePassword.stdout));
  console.log(
    "✓ Dry-run never opens D1; protected SQL/report retain credentials only in mode-0600 SQL",
  );

  mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('test'); } }",
    compatibilityDate: "2026-11-17",
    d1Databases: {
      DB: "offline-import",
      OCCUPIED: "occupied-existing",
      POLICIES: "reset-policies",
      PROTOCOLS: "extended-protocols",
      MULTIPLEX: "multiplex-protocols",
      NODE_CONFIG: "node-custom-config",
      MAJOR_PRICES: "major-prices",
    },
  });
  const db = await mf.getD1Database("DB"),
    occupied = await mf.getD1Database("OCCUPIED");
  await installSchema(db);
  assert.doesNotMatch(
    sql,
    /INSERT INTO wallet_ledger|UPDATE v2_user SET invite_user_id/,
  );
  console.log(
    "✓ Historical price/wallet/invitation fields are explicitly excluded; only entitlement data is imported",
  );

  const policyDb = await mf.getD1Database("POLICIES");
  await installSchema(policyDb);
  const policyFixture = structuredClone(fixture);
  policyFixture.default_reset_traffic_method = 4;
  setFixture(
    policyFixture,
    ["plans"],
    [0, 1, 2, 3, 4, null].map((method, index) => ({
      ...fixture.plans[0]!,
      id: index + 1,
      reset_traffic_method: method,
    })),
  );
  setFixture(
    policyFixture,
    ["users"],
    [0, 1, 2, 3, 4, null].map((method, index) => ({
      ...fixture.users[0]!,
      id: index + 1,
      email: `policy${index}@example.test`,
      uuid: randomUUID(),
      token: String(index + 1).repeat(32),
      plan_id: index + 1,
      invite_user_id: null,
      next_reset_at: method === 2 ? null : fixture.users[0]!.next_reset_at,
    })),
  );
  const converted = await generate(policyFixture);
  assert.deepEqual(converted.report.issues, []);
  const policySql = await readFile(join(converted.out, "import.sql"), "utf8");
  // Scheduler metadata alone must not make an otherwise empty business database nonempty.
  await policyDb.prepare("INSERT INTO job_state(job) VALUES('cleanup')").run();
  await policyDb.batch(
    statements(policySql).map((query) => policyDb.prepare(query)),
  );
  for (const key of ["server_push_interval", "server_pull_interval"])
    assert.equal(
      JSON.parse(
        required(
          await policyDb
            .prepare("SELECT value FROM v2_settings WHERE key=?")
            .bind(key)
            .first<{ value: string }>(),
        ).value,
      ),
      120,
      "Omitted imported intervals use the current 120-second default",
    );
  for (const [index, policy] of [
    "first_day_month",
    "monthly",
    "never",
    "first_day_year",
    "yearly",
    "inherit",
  ].entries()) {
    const plan = await policyDb
      .prepare("SELECT * FROM v2_plan WHERE id=?")
      .bind(index + 1)
      .first<PlanFixtureRow>();
    const user = await policyDb
      .prepare("SELECT * FROM v2_user WHERE id=?")
      .bind(index + 1)
      .first<UserFixtureRow>();
    assert.equal(required(plan).reset_policy, policy);
    assert.equal(
      required(user).reset_policy,
      policy === "inherit" ? "yearly" : policy,
    );
    assert.equal(
      required(user).next_reset_at,
      policy === "never" ? null : fixture.users[0]!.next_reset_at,
    );
    if (policy !== "never")
      assert.equal(
        required(user).reset_month,
        new Date(required(fixture.users[0]!.expired_at) * 1000).getUTCMonth() +
          1,
      );
  }
  assert.equal(
    required(
      await policyDb
        .prepare(
          "SELECT value FROM v2_settings WHERE key='reset_traffic_method'",
        )
        .first<{ value: string }>(),
    ).value,
    '"yearly"',
  );
  console.log(
    "✓ All Xboard reset policies and inherited system default import into real D1, preserving scheduled instants and annual anchors",
  );
  const nodeFixture = structuredClone(fixture);
  const outboundPassword = "fixture-outbound-secret";
  const dnsToken = "fixture-dns-secret";
  const singNode = {
    kernel_type: "singbox",
    custom_outbounds: [
      {
        tag: "egress",
        protocol: "socks",
        settings: {
          server: "127.0.0.1",
          server_port: 1080,
          username: "fixture",
          password: outboundPassword,
        },
      },
    ],
    custom_routes: [{ domain_suffix: ["example.test"], outbound: "egress" }],
    cert_config: {
      cert_mode: "dns",
      domain: "cert.example.test",
      email: "admin@example.test",
      dns_provider: "cloudflare",
      dns_env: { CLOUDFLARE_DNS_API_TOKEN: dnsToken },
    },
  };
  const xrayNode = {
    kernel_type: "xray",
    custom_outbounds: [
      {
        tag: "egress",
        protocol: "socks",
        settings: { servers: [{ address: "127.0.0.1", port: 1080 }] },
      },
    ],
    custom_routes: [
      { type: "field", domain: ["domain:example.test"], outboundTag: "egress" },
    ],
    cert_config: null,
  };
  Object.assign(nodeFixture.servers[0]!, singNode);
  Object.assign(nodeFixture.servers[1]!, xrayNode);
  const nodeExport = await generate(nodeFixture);
  assert.deepEqual(nodeExport.report.issues, []);
  const nodeSql = await readFile(join(nodeExport.out, "import.sql"), "utf8");
  for (const secret of [outboundPassword, dnsToken]) {
    assert.ok(nodeSql.includes(secret));
    assert.ok(!JSON.stringify(nodeExport.report).includes(secret));
    assert.ok(!nodeExport.stdout.includes(secret));
    assert.ok(!nodeExport.stderr.includes(secret));
  }
  const nodeDb = await mf.getD1Database("NODE_CONFIG");
  await installSchema(nodeDb);
  await nodeDb.batch(statements(nodeSql).map((sql) => nodeDb.prepare(sql)));
  for (const [id, expected] of [
    [21, singNode],
    [22, xrayNode],
  ]) {
    const row = await nodeDb
      .prepare("SELECT protocol_settings FROM v2_server WHERE id=?")
      .bind(id)
      .first<{ protocol_settings: string }>();
    assert.deepEqual(
      JSON.parse(required(row).protocol_settings).node,
      expected,
    );
  }
  const invalidNodeConfig = [
    (n: unknown) => {
      setFixture(n, ["kernel_type"], "");
    },
    (n: unknown) => {
      setFixture(n, ["custom_outbounds", 0, "tag"], "direct");
    },
    (n: unknown) => {
      setFixture(n, ["custom_outbounds", 0, "settings", "type"], "http");
    },
    (n: unknown) => {
      setFixture(n, ["custom_outbounds", 0, "settings", "detour"], "egress");
    },
    (n: unknown) => {
      setFixture(n, ["custom_outbounds", 0, "proxy_tag"], "direct");
    },
    (n: unknown) => {
      setFixture(n, ["custom_routes", 0, "outbound"], "missing");
    },
    (n: unknown) => {
      setFixture(n, ["custom_routes", 0, "match"], {
        domains: ["example.test"],
      });
    },
    (n: unknown) => {
      setFixture(n, ["cert_config", "dns_env", "UNKNOWN_SECRET"], dnsToken);
    },
    (n: unknown) => {
      setFixture(n, ["cert_config", "cert_mode"], "file");
    },
    (n: unknown) => {
      setFixture(n, ["cert_config", "key_content"], dnsToken);
    },
    (n: unknown) => {
      setFixture(n, ["custom_route_rules"], [{ action: { type: "block" } }]);
    },
    (n: unknown) => {
      setFixture(n, ["protocol_settings", "node"], {});
    },
  ];
  for (const mutate of invalidNodeConfig) {
    const invalid = structuredClone(nodeFixture);
    mutate(invalid.servers[0]!);
    const rejected = await generate(invalid, ["--allow-unmapped"], false);
    await assert.rejects(stat(join(rejected.out, "import.sql")), {
      code: "ENOENT",
    });
    for (const secret of [dnsToken, outboundPassword])
      assert.ok(!JSON.stringify(rejected.report).includes(secret));
  }
  console.log(
    `✓ Node custom config import preserves kernel-specific egress/routes and private certificate fields, with ${invalidNodeConfig.length} hard rejections`,
  );

  const muxFixture = structuredClone(fixture);
  setFixture(muxFixture, ["servers", 0, "protocol_settings", "multiplex"], {
    enabled: 1,
    protocol: "smux",
    max_connections: "4",
    min_streams: 8,
    padding: true,
  });
  setFixture(muxFixture, ["servers", 1, "protocol_settings", "flow"], "");
  setFixture(muxFixture, ["servers", 1, "protocol_settings", "multiplex"], {
    enabled: true,
    protocol: "yamux",
    brutal: { enabled: true, up_mbps: 20, down_mbps: 80 },
  });
  setFixture(muxFixture, ["servers", 2, "protocol_settings", "multiplex"], {
    enabled: true,
    protocol: "h2mux",
    max_streams: 16,
  });
  const muxExport = await generate(muxFixture);
  assert.equal(muxExport.report.issues.length, 1);
  assert.equal(required(muxExport.report.issues[0]).code, "brutal_direction");
  assert.equal(required(muxExport.report.issues[0]).severity, "warning");
  const muxDb = await mf.getD1Database("MULTIPLEX");
  await installSchema(muxDb);
  await muxDb.batch(
    statements(await readFile(join(muxExport.out, "import.sql"), "utf8")).map(
      (sql) => muxDb.prepare(sql),
    ),
  );
  const muxDefaults = {
    enabled: false,
    protocol: "yamux",
    max_connections: 0,
    min_streams: 0,
    max_streams: 0,
    padding: false,
    brutal: { enabled: false, up_mbps: 0, down_mbps: 0 },
  };
  for (const [id, expected] of [
    [
      21,
      {
        ...muxDefaults,
        enabled: true,
        protocol: "smux",
        max_connections: 4,
        min_streams: 8,
        padding: true,
      },
    ],
    [
      22,
      {
        ...muxDefaults,
        enabled: true,
        brutal: { enabled: true, up_mbps: 20, down_mbps: 80 },
      },
    ],
    [23, { ...muxDefaults, enabled: true, protocol: "h2mux", max_streams: 16 }],
    [24, muxDefaults],
  ]) {
    const row = await muxDb
      .prepare("SELECT protocol_settings FROM v2_server WHERE id=?")
      .bind(id)
      .first<{ protocol_settings: string }>();
    assert.deepEqual(
      JSON.parse(required(row).protocol_settings).multiplex,
      expected,
    );
  }
  const invalidMux = [
    (f: unknown) => {
      setFixture(f, ["servers", 0, "protocol_settings", "multiplex"], []);
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 0, "protocol_settings", "multiplex", "protocol"],
        "h3mux",
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 0, "protocol_settings", "multiplex", "enabled"],
        false,
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 0, "protocol_settings", "multiplex", "max_connections"],
        1025,
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 0, "protocol_settings", "multiplex", "min_streams"],
        65536,
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 0, "protocol_settings", "multiplex", "max_streams"],
        65536,
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 0, "protocol_settings", "multiplex", "min_streams"],
        1.5,
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 0, "protocol_settings", "multiplex", "max_connections"],
        0,
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 0, "protocol_settings", "multiplex", "max_streams"],
        1,
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 0, "protocol_settings", "multiplex", "unknown"],
        null,
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 0, "protocol_settings", "multiplex", "brutal"],
        { unknown: 0 },
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 0, "protocol_settings", "multiplex", "brutal"],
        { up_mbps: 20 },
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 1, "protocol_settings", "multiplex", "brutal"],
        [],
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 1, "protocol_settings", "multiplex", "brutal", "up_mbps"],
        0,
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 1, "protocol_settings", "multiplex", "brutal", "down_mbps"],
        100001,
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 1, "protocol_settings", "multiplex", "brutal", "up_mbps"],
        -1,
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 1, "protocol_settings", "multiplex", "max_connections"],
        1,
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 1, "protocol_settings", "multiplex", "min_streams"],
        1,
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 1, "protocol_settings", "multiplex", "max_streams"],
        1,
      );
    },
    (f: unknown) => {
      setFixture(f, ["servers", 1, "protocol_settings", "network"], "ws");
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 1, "protocol_settings", "flow"],
        "xtls-rprx-vision",
      );
    },
    (f: unknown) => {
      setFixture(
        f,
        ["servers", 1, "protocol_settings", "encryption"],
        encryptedPair,
      );
    },
    (f: unknown) => {
      setFixture(f, ["servers", 0, "protocol_settings", "network"], "xhttp");
    },
    (f: unknown) => {
      setFixture(f, ["servers", 3, "protocol_settings", "multiplex"], {
        enabled: true,
      });
    },
  ];
  for (const mutate of invalidMux) {
    const invalid = structuredClone(muxFixture);
    mutate(invalid);
    const rejected = await generate(invalid, ["--allow-unmapped"], false);
    assert.ok(
      rejected.report.issues.some((issue) => issue.severity === "error"),
    );
    await assert.rejects(stat(join(rejected.out, "import.sql")), {
      code: "ENOENT",
    });
  }
  console.log(
    `✓ Multiplex import preserves smux/yamux/h2mux, client-perspective 20/80 with direction notice, defaults and ${invalidMux.length} hard rejections even with allow-unmapped`,
  );

  const protocolDb = await mf.getD1Database("PROTOCOLS");
  await installSchema(protocolDb);
  for (const type of ["mieru"]) {
    const invalid = structuredClone(fixture);
    setFixture(invalid, ["servers", 0, "type"], type);
    setFixture(invalid, ["servers", 0, "protocol_settings"], {});
    const rejected = await generate(invalid, ["--allow-unmapped"], false);
    await assert.rejects(stat(join(rejected.out, "import.sql")), {
      code: "ENOENT",
    });
  }
  for (const key of ["mieru", "traffic_pattern"]) {
    const invalid = structuredClone(fixture);
    setFixture(invalid, ["servers", 0, "protocol_settings", key], {});
    const rejected = await generate(invalid, ["--allow-unmapped"], false);
    await assert.rejects(stat(join(rejected.out, "import.sql")), {
      code: "ENOENT",
    });
  }
  const protocolFixture = {
    ...structuredClone(fixture),
    server_push_interval: 120,
    server_pull_interval: 180,
    routes: [] as {
      id: number;
      remarks: string;
      match: string[];
      action: string;
      action_value: string | null;
    }[],
  };
  protocolFixture.server_push_interval = 120;
  protocolFixture.server_pull_interval = 180;
  protocolFixture.routes = [
    {
      id: 7,
      remarks: "Deny test",
      match: ["domain:blocked.example.test"],
      action: "block",
      action_value: null,
    },
    {
      id: 8,
      remarks: "Local DNS",
      match: ["domain:internal.example.test"],
      action: "dns",
      action_value: "127.0.0.1:53",
    },
  ];
  setFixture(protocolFixture, ["servers", 0, "route_ids"], [8, 7]);
  setFixture(protocolFixture, ["servers", 0, "rate_time_enable"], true);
  setFixture(
    protocolFixture,
    ["servers", 0, "rate_time_ranges"],
    [
      { start: "08:00", end: "09:00", rate: "1.5" },
      { start: "09:00", end: "10:00", rate: 2 },
      { start: "23:59", end: "23:59", rate: 0 },
    ],
  );
  const alias = {
    ...structuredClone(protocolFixture.servers[0]!),
    id: 60,
    code: null,
    parent_id: 21,
    name: "Alias entrance",
    host: "alias.example.test",
  };
  // Child before parent in the export still inserts after the independent node.
  setFixture(protocolFixture, ["servers"], [alias, ...protocolFixture.servers]);
  const sourceSS = protocolFixture.servers.find((n) => n.id === 24),
    sourceHy = protocolFixture.servers.find((n) => n.id === 25),
    sourceTuic = protocolFixture.servers.find((n) => n.id === 26);
  setFixture(required(sourceSS), ["created_at"], 1_700_000_000);
  setFixture(
    sourceSS,
    ["protocol_settings", "cipher"],
    "2022-blake3-aes-128-gcm",
  );
  setFixture(sourceSS, ["protocol_settings", "plugin"], "v2ray-plugin");
  setFixture(
    sourceSS,
    ["protocol_settings", "plugin_opts"],
    "mode=websocket;host=ws.example.test;path=/ws\\;a\\=b;mux=0;tls",
  );
  appendFixture(protocolFixture, ["servers"], {
    ...structuredClone(sourceSS),
    id: 27,
    protocol_settings: { cipher: "2022-blake3-aes-256-gcm" },
  });
  setFixture(sourceHy, ["protocol_settings", "obfs"], {
    open: true,
    type: "salamander",
    password: "migration-obfs+&=",
  });
  setFixture(sourceHy, ["protocol_settings", "bandwidth"], {
    up: 20,
    down: 80,
  });
  // The real upstream export stores the hopping range in port, not necessarily ports.
  required(sourceHy).port = "20000-21000";
  required(sourceHy).server_port = 8443;
  setFixture(sourceHy, ["protocol_settings", "hop_interval"], 15);
  deleteFixture(sourceTuic, ["protocol_settings", "alpn"]);
  for (const source of [sourceTuic, sourceHy])
    setFixture(source, ["protocol_settings", "tls", "ech"], {
      enabled: true,
      config: echBase64,
      key: echKey,
    });
  setFixture(
    sourceTuic,
    ["protocol_settings", "congestion_control"],
    "new_reno",
  );
  setFixture(sourceTuic, ["protocol_settings", "udp_relay_mode"], "quic");
  const xhttpExtra = {
    headers: { "X-Route": "migration" },
    xPaddingBytes: "128-256",
    scMaxEachPostBytes: 131072,
    noGRPCHeader: true,
    xmux: { maxConnections: 2, hKeepAlivePeriod: 20 },
    downloadSettings: {
      address: "download.example.test",
      port: 443,
      network: "xhttp",
      security: "tls",
      tlsSettings: {
        serverName: "download.example.test",
        allowInsecure: false,
        alpn: ["h2"],
        fingerprint: "chrome",
      },
      xhttpSettings: {
        path: "/down",
        host: "",
        xPaddingBytes: "128-256",
        noGRPCHeader: true,
      },
    },
  };
  appendFixture(
    protocolFixture,
    ["servers"],
    {
      id: 61,
      type: "anytls",
      name: "AnyTLS migration",
      host: "anytls.example.test",
      port: 443,
      group_ids: [4],
      protocol_settings: {
        tls: { server_name: "anytls.example.test" },
        padding_scheme: upstreamAnyTlsPadding,
      },
    },
    {
      id: 62,
      type: "naive",
      name: "Naive migration",
      host: "naive.example.test",
      port: 443,
      group_ids: [4],
      protocol_settings: {
        tls: 1,
        tls_settings: { server_name: "naive.example.test" },
      },
    },
    {
      id: 63,
      type: "vless",
      name: "XHTTP import",
      host: "xhttp.example.test",
      port: 443,
      group_ids: [4],
      protocol_settings: {
        tls: 1,
        network: "xhttp",
        network_settings: {
          host: "front.example.test",
          path: "/upload",
          mode: "stream-up",
          extra: JSON.stringify(xhttpExtra),
        },
      },
    },
    {
      id: 64,
      type: "vmess",
      name: "Upgrade import",
      host: "upgrade.example.test",
      port: 443,
      group_ids: [4],
      protocol_settings: {
        tls: 1,
        utls: { enabled: true, fingerprint: "qq" },
        network: "httpupgrade",
        network_settings: { host: "front.example.test", path: "/upgrade" },
      },
    },
    {
      id: 65,
      type: "trojan",
      name: "Early data import",
      host: "ws.example.test",
      port: 443,
      group_ids: [4],
      protocol_settings: {
        tls: 1,
        network: "ws",
        network_settings: {
          headers: { Host: "front.example.test" },
          path: "/ws?keep=one%20two&%65%64=2048&next=2",
          maxEarlyData: 2048,
          earlyDataHeaderName: "Sec-WebSocket-Protocol",
        },
      },
    },
  );
  appendFixture(protocolFixture, ["servers"], {
    id: 66,
    type: "vless",
    name: "ECH encrypted import",
    host: "crypto.example.test",
    port: 443,
    group_ids: [4],
    protocol_settings: {
      tls: 1,
      network: "tcp",
      encryption: encryptedPair,
      tls_settings: {
        server_name: "inner.example.test",
        ech: { enabled: true, config: echBase64, key: echKey },
      },
    },
  });
  for (const [id, type, reality] of [
    [67, "vmess", false],
    [68, "trojan", false],
    [69, "trojan", true],
    [70, "vless", true],
  ]) {
    appendFixture(protocolFixture, ["servers"], {
      id,
      type,
      name: `${type} XHTTP ${reality}`,
      host: "xhttp.example.test",
      port: 443,
      group_ids: [4],
      protocol_settings: {
        tls: reality ? 2 : 1,
        network: "xhttp",
        network_settings: {
          path: "/protocol/",
          host: "front.example.test",
          mode: "packet-up",
          extra: { headers: { "X-Test": "import" }, xPaddingBytes: 128 },
        },
        ...(reality
          ? {
              reality_settings: {
                server_name: "reality.example.test",
                server_port: "9443",
                public_key: realityPair.x,
                private_key: realityPair.d,
                short_id: "1234",
              },
            }
          : { tls_settings: { server_name: "xhttp.example.test" } }),
      },
    });
  }
  const proxyCases: [
    number,
    string,
    { tls: number; tls_settings?: { server_name: string } },
  ][] = [
    [71, "socks", { tls: 0 }],
    [
      72,
      "socks",
      { tls: 1, tls_settings: { server_name: "socks.example.test" } },
    ],
    [73, "http", { tls: 0 }],
    [
      74,
      "http",
      { tls: 1, tls_settings: { server_name: "http.example.test" } },
    ],
  ];
  for (const [id, type, protocol_settings] of proxyCases)
    appendFixture(protocolFixture, ["servers"], {
      id,
      type,
      name: `Proxy import ${id}`,
      host: `${type}.example.test`,
      port: 8443,
      group_ids: [4],
      protocol_settings,
    });
  const protocolExport = await generate(protocolFixture);
  assert.deepEqual(protocolExport.report.issues, []);
  const protocolSQL = await readFile(
    join(protocolExport.out, "import.sql"),
    "utf8",
  );
  await protocolDb.batch(
    statements(protocolSQL).map((query) => protocolDb.prepare(query)),
  );
  for (const [id, type, original] of proxyCases) {
    const stored = await protocolDb
      .prepare("SELECT type,protocol_settings FROM v2_server WHERE id=?")
      .bind(id)
      .first<{ type: string; protocol_settings: string }>();
    assert.equal(required(stored).type, type);
    const settings = JSON.parse(required(stored).protocol_settings);
    assert.equal(settings.tls.enabled, !!required(original).tls);
    assert.equal(
      settings.tls.server_name,
      required(original).tls_settings?.server_name ?? "",
    );
  }
  for (const [id, patch] of [
    [71, { udp_over_tcp: true }],
    [73, { headers: { "X-Proxy": "drop" } }],
    [74, { username: "fixed-user" }],
    [73, { network: "ws" }],
    [71, { network_settings: { path: "/drop" } }],
  ]) {
    const invalid = structuredClone(protocolFixture);
    Object.assign(
      required(invalid.servers.find((s) => s.id === id)).protocol_settings,
      patch,
    );
    const rejected = await generate(invalid, ["--allow-unmapped"], false);
    await assert.rejects(stat(join(rejected.out, "import.sql")), {
      code: "ENOENT",
    });
  }
  {
    const invalid = structuredClone(protocolFixture);
    setFixture(
      required(invalid.servers.find((s) => s.id === 71)),
      ["ports"],
      "8000-9000",
    );
    const rejected = await generate(invalid, ["--allow-unmapped"], false);
    await assert.rejects(stat(join(rejected.out, "import.sql")), {
      code: "ENOENT",
    });
  }
  console.log(
    "✓ SOCKS5 and HTTP/HTTPS settings import exactly; unsupported endpoint/auth/transport semantics cannot be discarded with allow-unmapped",
  );
  for (const id of [67, 68, 69, 70]) {
    const stored = await protocolDb
      .prepare("SELECT type,protocol_settings FROM v2_server WHERE id=?")
      .bind(id)
      .first<{ type: string; protocol_settings: string }>();
    assert.equal(
      required(stored).type,
      id === 67 ? "vmess" : id === 70 ? "vless" : "trojan",
    );
    const settings = JSON.parse(required(stored).protocol_settings);
    assert.equal(settings.transport.kind, "xhttp");
    assert.equal(settings.transport.mode, "packet-up");
    assert.equal(settings.transport.extra.xPaddingBytes, "128");
    assert.equal(settings.transport.extra.headers["X-Test"], "import");
    if (id >= 69) {
      assert.equal(settings.reality_server_port, 9443);
      assert.equal(settings.reality_private_key, realityPair.d);
    }
  }
  for (const patch of [
    {
      reality_settings: {
        server_name: "reality.example.test",
        server_port: 0,
        public_key: realityPair.x,
        private_key: realityPair.d,
      },
    },
    {
      reality_settings: {
        server_name: "reality.example.test",
        server_port: 65536,
        public_key: realityPair.x,
        private_key: realityPair.d,
      },
    },
    {
      network_settings: {
        path: "/xhttp",
        extra: {
          downloadSettings: {
            network: "xhttp",
            address: "download.example.test",
            port: 443,
            security: "tls",
            tlsSettings: { serverName: "download.example.test" },
            xhttpSettings: { path: "/proxy" },
          },
        },
      },
    },
  ]) {
    const invalid = structuredClone(protocolFixture);
    Object.assign(
      required(invalid.servers.find((s) => s.id === 69)).protocol_settings,
      patch,
    );
    const rejected = await generate(invalid, ["--allow-unmapped"], false);
    await assert.rejects(stat(join(rejected.out, "import.sql")), {
      code: "ENOENT",
    });
  }
  console.log(
    "✓ Latest Xboard VMess/Trojan XHTTP and VLESS/Trojan Reality preserve mode/extra and server target port; unsupported Reality download and invalid target ports reject atomically",
  );
  const importedSip003 = JSON.parse(
    required(
      await protocolDb
        .prepare("SELECT protocol_settings FROM v2_server WHERE id=24")
        .first<{ protocol_settings: string }>(),
    ).protocol_settings,
  ).sip003;
  assert.deepEqual(importedSip003, {
    enabled: true,
    host: "ws.example.test",
    path: "/ws;a=b",
    tls: true,
    mux: false,
  });
  for (const [plugin, plugin_opts] of [
    ["obfs-local", "obfs=http"],
    ["v2ray-plugin", "mode=quic"],
    ["v2ray-plugin", "tls=false"],
    ["v2ray-plugin", "mux=2"],
    ["v2ray-plugin", "host=first;host=second"],
    ["v2ray-plugin", "server"],
    ["v2ray-plugin", "cert=/private/key.pem"],
    ["v2ray-plugin", "headers=X-Custom"],
    ["v2ray-plugin", "path=/ws?ed=2048"],
    ["v2ray-plugin", "path=/a%2Fb"],
    ["v2ray-plugin", "path=/ws\\"],
    [null, "tls"],
  ]) {
    const invalid = structuredClone(protocolFixture);
    Object.assign(
      required(invalid.servers.find((node) => node.id === 24))
        .protocol_settings,
      { plugin, plugin_opts },
    );
    const rejected = await generate(invalid, ["--allow-unmapped"], false);
    assert.equal(rejected.report.apply_status, "blocked");
    await assert.rejects(stat(join(rejected.out, "import.sql")), {
      code: "ENOENT",
    });
  }
  console.log(
    "✓ SIP003 escaped WS/WSS options and SS2022 multi-user settings survive import; unknown/duplicate/unsafe flags fail atomically even with allow-unmapped",
  );
  assert.equal(protocolExport.report.counts.routes, 2);
  for (const [key, expected] of [
    ["server_push_interval", 120],
    ["server_pull_interval", 180],
  ])
    assert.equal(
      JSON.parse(
        required(
          await protocolDb
            .prepare("SELECT value FROM v2_settings WHERE key=?")
            .bind(key)
            .first<{ value: string }>(),
        ).value,
      ),
      expected,
    );
  for (const invalidInterval of [
    { server_push_interval: 300 },
    { server_push_interval: 0 },
    { server_pull_interval: 3601 },
    { server_pull_interval: "60" },
  ]) {
    const rejected = await generate(
      { ...protocolFixture, ...invalidInterval },
      ["--allow-unmapped"],
      false,
    );
    assert.ok(
      rejected.report.issues.some(
        (issue) => issue.code === "invalid_node_interval",
      ),
    );
    assert.equal(rejected.report.apply_status, "blocked");
    await assert.rejects(stat(join(rejected.out, "import.sql")), {
      code: "ENOENT",
    });
  }
  const importedAlias = await protocolDb
    .prepare("SELECT parent_id,rate_time_ranges FROM v2_server WHERE id=60")
    .first<{ parent_id: number | null; rate_time_ranges: string }>();
  assert.equal(required(importedAlias).parent_id, 21);
  assert.deepEqual(JSON.parse(required(importedAlias).rate_time_ranges), [
    { start: "08:00", end: "09:01", rate_bps: 15000 },
    { start: "09:01", end: "10:01", rate_bps: 20000 },
    { start: "23:59", end: "24:00", rate_bps: 0 },
  ]);
  assert.deepEqual(
    (
      await protocolDb
        .prepare(
          "SELECT route_id FROM server_route_binding WHERE server_id=60 ORDER BY position",
        )
        .all<{ route_id: number }>()
    ).results.map((r) => r.route_id),
    [8, 7],
  );
  assert.deepEqual(
    JSON.parse(
      required(
        await protocolDb
          .prepare("SELECT protocol_settings FROM v2_server WHERE id=61")
          .first<{ protocol_settings: string }>(),
      ).protocol_settings,
    ).anytls.padding_scheme,
    upstreamAnyTlsPadding,
  );
  assert.equal(
    required(
      await protocolDb
        .prepare("SELECT type FROM v2_server WHERE id=62")
        .first<{ type: string }>(),
    ).type,
    "naive",
  );
  const importedTransport = async (id: number) =>
    JSON.parse(
      required(
        await protocolDb
          .prepare("SELECT protocol_settings FROM v2_server WHERE id=?")
          .bind(id)
          .first<{ protocol_settings: string }>(),
      ).protocol_settings,
    ).transport;
  assert.deepEqual(await importedTransport(63), {
    kind: "xhttp",
    path: "/upload",
    host: "front.example.test",
    hosts: [],
    service_name: "",
    max_early_data: 0,
    early_data_header_name: "",
    mode: "stream-up",
    extra: {
      ...xhttpExtra,
      scMaxEachPostBytes: "131072",
      xmux: { ...xhttpExtra.xmux, maxConnections: "2" },
    },
  });
  assert.equal((await importedTransport(64)).kind, "httpupgrade");
  const importedQq = await protocolDb
    .prepare(
      "SELECT json_extract(protocol_settings,'$.tls.fingerprint') AS fp FROM v2_server WHERE id=64",
    )
    .first();
  assert.equal(required(importedQq).fp, "qq");
  const importedCrypto = JSON.parse(
    required(
      await protocolDb
        .prepare("SELECT protocol_settings FROM v2_server WHERE id=66")
        .first<{ protocol_settings: string }>(),
    ).protocol_settings,
  );
  assert.equal(importedCrypto.encryption.encryption, encryptedPair.encryption);
  assert.equal(importedCrypto.encryption.decryption, encryptedPair.decryption);
  assert.equal(importedCrypto.ech_private_key, echKey);
  assert.equal(
    importedCrypto.tls.ech.config
      .split("\n")
      .filter((l: string) => !l.startsWith("-----"))
      .join(""),
    echBase64,
  );
  for (const change of [
    (p: unknown) => {
      setFixture(p, ["tls_settings", "ech", "key"], "bad private key");
    },
    (p: unknown) => {
      setFixture(p, ["tls_settings", "ech", "config"], "invalid configuration");
    },
    (p: unknown) => {
      setFixture(
        p,
        ["tls_settings", "ech", "config_path"],
        "/private/remote-config",
      );
    },
    (p: unknown) => {
      setFixture(p, ["tls_settings", "allow_insecure"], true);
    },
    (p: unknown) => {
      setFixture(
        p,
        ["encryption", "decryption"],
        `mlkem768x25519plus.native.300s.${realityPair.d}`,
      );
    },
    (p: unknown) => {
      setFixture(
        p,
        ["encryption", "decryption"],
        [
          "mlkem768x25519plus.native.300-600s",
          ...vlessChain.map((key) => key.d).reverse(),
        ].join("."),
      );
    },
    (p: unknown) => {
      setFixture(
        p,
        ["encryption", "encryption"],
        encryptedPair.encryption + "." + realityPair.x,
      );
    },
  ]) {
    const invalid = structuredClone(protocolFixture);
    change(
      required(invalid.servers.find((s) => s.id === 66)).protocol_settings,
    );
    await generate(invalid, ["--allow-unmapped"], false);
  }
  console.log(
    "✓ ECH and eight mixed X25519/ML-KEM-768 pairs with independent padding import intact; malformed settings, swapped keys and public config file paths reject atomically",
  );
  assert.deepEqual(await importedTransport(65), {
    kind: "ws",
    path: "/ws?keep=one%20two&next=2",
    host: "front.example.test",
    hosts: [],
    service_name: "",
    max_early_data: 2048,
    early_data_header_name: "Sec-WebSocket-Protocol",
    mode: "auto",
    extra: {},
  });
  for (const mutate of [
    (v: typeof protocolFixture) => {
      setFixture(
        v.servers.find((s) => s.id === 64),
        ["protocol_settings", "network_settings", "path"],
        "/upgrade?x=1",
      );
    },
    (v: typeof protocolFixture) => {
      setFixture(
        v.servers.find((s) => s.id === 64),
        ["protocol_settings", "network_settings", "path"],
        "/upgrade%2Fencoded",
      );
    },
    (v: typeof protocolFixture) => {
      setFixture(
        v.servers.find((s) => s.id === 65),
        ["protocol_settings", "network_settings", "maxEarlyData"],
        1024,
      );
    },
    (v: typeof protocolFixture) => {
      setFixture(
        v.servers.find((s) => s.id === 65),
        ["protocol_settings", "network_settings", "path"],
        "/ws?ed=8192",
      );
    },
    (v: typeof protocolFixture) => {
      setFixture(
        v.servers.find((s) => s.id === 65),
        ["protocol_settings", "network_settings", "earlyDataHeaderName"],
        "X-Early-Data",
      );
    },
    (v: typeof protocolFixture) => {
      setFixture(
        v.servers.find((s) => s.id === 63),
        ["protocol_settings", "network_settings", "extra"],
        {
          downloadSettings: { address: "other.example.test" },
        },
      );
    },
    (v: typeof protocolFixture) => {
      setFixture(
        v.servers.find((s) => s.id === 64),
        ["protocol_settings", "network_settings", "headers"],
        {
          Authorization: "not-a-real-key",
        },
      );
    },
    (v: typeof protocolFixture) => {
      setFixture(
        v.servers.find((s) => s.id === 64),
        ["protocol_settings", "network_settings", "headers"],
        {
          Host: "conflicting.example.test",
        },
      );
    },
    (v: typeof protocolFixture) => {
      setFixture(
        v.servers.find((s) => s.id === 63),
        ["type"],
        "shadowsocks",
      );
    },
  ]) {
    const invalid = structuredClone(protocolFixture);
    mutate(invalid);
    await generate(invalid, ["--allow-unmapped"], false);
  }
  console.log(
    "✓ HTTPUpgrade/XHTTP and WS early-data normalize without losing path queries; conflicting or unsupported network semantics are rejected even with allow-unmapped",
  );
  for (const extra of [
    JSON.parse('{"headers":{"__proto__":"must-not-be-dropped"}}'),
    { ...xhttpExtra, unsupportedField: true },
    { ...xhttpExtra, headers: { Host: "not-allowed.example.test" } },
    { ...xhttpExtra, xmux: { maxConnections: 2, maxConcurrency: "1-4" } },
    { ...xhttpExtra, xPaddingBytes: "0-128" },
    {
      ...xhttpExtra,
      downloadSettings: {
        ...xhttpExtra.downloadSettings,
        tlsSettings: {
          ...xhttpExtra.downloadSettings.tlsSettings,
          privateKey: "DO-NOT-PUBLISH",
        },
      },
    },
    {
      ...xhttpExtra,
      downloadSettings: {
        ...xhttpExtra.downloadSettings,
        xhttpSettings: {
          path: "/down",
          downloadSettings: xhttpExtra.downloadSettings,
        },
      },
    },
  ]) {
    const invalid = structuredClone(protocolFixture);
    setFixture(
      required(
        required(invalid.servers.find((server) => server.id === 63))
          .protocol_settings.network_settings,
      ),
      ["extra"],
      extra,
    );
    await generate(invalid, ["--allow-unmapped"], false);
  }
  console.log(
    "✓ XHTTP extra JSON preserves independent download TLS and advanced ranges; unknown, recursive, conflicting and private fields refuse import even with allow-unmapped",
  );
  for (const mutate of [
    (value: typeof protocolFixture) => {
      setFixture(value, ["source_timezone"], "Asia/Shanghai");
    },
    (value: typeof protocolFixture) => {
      setFixture(value, ["servers", 0, "parent_id"], 999);
    },
    (value: typeof protocolFixture) => {
      setFixture(value, ["servers", 0, "parent_id"], 60);
    },
    (value: typeof protocolFixture) => {
      setFixture(
        value.servers.find((n) => n.id === 21),
        ["parent_id"],
        60,
      );
    },
    (value: typeof protocolFixture) => {
      setFixture(value, ["servers", 0, "group_ids"], []);
    },
    (value: typeof protocolFixture) => {
      setFixture(value, ["servers", 0, "route_ids"], [999]);
    },
    (value: typeof protocolFixture) => {
      setFixture(value, ["routes", 0, "action"], "unknown");
    },
    (value: typeof protocolFixture) => {
      setFixture(
        value,
        ["servers", 0, "rate_time_ranges", 0, "start"],
        "10:00",
      );
    },
  ]) {
    const invalid = structuredClone(protocolFixture);
    mutate(invalid);
    const rejected = await generate(invalid, [], false);
    assert.ok(rejected.report.issues.some((i) => i.severity === "error"));
  }
  console.log(
    "✓ ordered server routes, child-before-parent aliases, inclusive UTC source windows and AnyTLS/Naive preserve operational semantics; incompatible topology/timezones are rejected",
  );
  for (const [id, length] of [
    [24, 16],
    [27, 32],
  ]) {
    const settings = JSON.parse(
      required(
        await protocolDb
          .prepare("SELECT protocol_settings FROM v2_server WHERE id=?")
          .bind(id)
          .first<{ protocol_settings: string }>(),
      ).protocol_settings,
    );
    const expected = Buffer.from(
      createHash("md5").update("1700000000").digest("hex").slice(0, length),
      "ascii",
    ).toString("base64");
    assert.equal(
      settings.ss2022.server_key,
      expected,
      "Legacy server key must preserve source creation time derivation",
    );
  }
  const hySettings = JSON.parse(
    required(
      await protocolDb
        .prepare("SELECT protocol_settings FROM v2_server WHERE id=25")
        .first<{ protocol_settings: string }>(),
    ).protocol_settings,
  );
  assert.deepEqual(hySettings.hysteria2, {
    obfs: { enabled: true, password: "migration-obfs+&=" },
    up_mbps: 20,
    down_mbps: 80,
    ports: "20000-21000",
    hop_interval: 15,
  });
  assert.deepEqual(
    await protocolDb
      .prepare("SELECT port,server_port FROM v2_server WHERE id=25")
      .first<{ port: number; server_port: number }>(),
    { port: 20000, server_port: 8443 },
  );
  const hoppingAlias = structuredClone(protocolFixture);
  setFixture(
    required(hoppingAlias.servers.find((n) => n.id === 25)),
    ["ports"],
    "20000-21000",
  );
  assert.deepEqual((await generate(hoppingAlias)).report.issues, []);
  const explicitHopping = structuredClone(protocolFixture);
  Object.assign(required(explicitHopping.servers.find((n) => n.id === 25)), {
    port: 443,
    ports: "65535,1-2",
  });
  const explicitGenerated = await generate(explicitHopping);
  assert.deepEqual(explicitGenerated.report.issues, []);
  assert.match(
    await readFile(join(explicitGenerated.out, "import.sql"), "utf8"),
    /"ports":"1-2,65535"/,
  );
  for (const mutate of [
    (n: unknown) => {
      setFixture(n, ["ports"], "20001-21000");
    },
    (n: unknown) => {
      setFixture(n, ["ports"], "");
    },
    (n: unknown) => {
      setFixture(n, ["port"], "1-5,5-9");
    },
    (n: unknown) => {
      setFixture(n, ["port"], "65536-65537");
    },
    (n: unknown) => {
      setFixture(n, ["port"], "1-1");
    },
    (n: unknown) => {
      setFixture(n, ["port"], "1,2\n");
    },
    (n: unknown) => {
      setFixture(n, ["protocol_settings", "hop_interval"], 4);
    },
    (n: unknown) => {
      setFixture(n, ["protocol_settings", "hop_interval"], 86401);
    },
    (n: unknown) => {
      setFixture(n, ["protocol_settings", "hop_interval"], 5.5);
    },
    (n: unknown) => {
      setFixture(n, ["port"], 443);
    },
    (n: unknown) => {
      setFixture(n, ["protocol_settings", "hopInterval"], 15);
    },
    (n: unknown) => {
      setFixture(n, ["protocol_settings", "minHopInterval"], 5);
    },
    (n: unknown) => {
      setFixture(n, ["protocol_settings", "maxHopInterval"], 60);
    },
    (n: unknown) => {
      setFixture(n, ["protocol_settings", "hop_interval_max"], 60);
    },
    (n: unknown) => {
      setFixture(n, ["protocol_settings", "ports"], "1,2");
    },
  ]) {
    const invalid = structuredClone(protocolFixture);
    mutate(invalid.servers.find((n) => n.id === 25));
    await generate(invalid, ["--allow-unmapped"], false);
  }
  for (const override of [{ port: "1-2" }, { ports: "1-2" }]) {
    const invalid = structuredClone(fixture);
    Object.assign(required(invalid.servers.find((n) => n.id === 21)), override);
    await generate(invalid, ["--allow-unmapped"], false);
  }
  console.log(
    "✓ Hysteria 2 import: real ranged port, explicit/equivalent ports, independent listener and 17 strict semantic rejection cases",
  );
  const tuicSettings = JSON.parse(
    required(
      await protocolDb
        .prepare("SELECT protocol_settings FROM v2_server WHERE id=26")
        .first<{ protocol_settings: string }>(),
    ).protocol_settings,
  );
  assert.deepEqual(tuicSettings.tls.alpn, ["h3"]);
  for (const settings of [tuicSettings, hySettings]) {
    assert.equal(settings.ech_private_key, echKey);
    assert.equal(settings.tls.ech.enabled, true);
  }
  assert.deepEqual(tuicSettings.tuic, {
    congestion_control: "new_reno",
    udp_relay_mode: "quic",
    heartbeat: "10s",
    zero_rtt_handshake: false,
  });
  const noTimestamp = structuredClone(protocolFixture);
  const keyless = noTimestamp.servers.find((n) => n.id === 24);
  deleteFixture(required(keyless), ["created_at"]);
  await generate(noTimestamp, [], false);
  setFixture(
    required(keyless),
    ["server_key"],
    Buffer.alloc(16, 7).toString("base64"),
  );
  assert.deepEqual((await generate(noTimestamp)).report.issues, []);
  const wrongPair = structuredClone(fixture);
  setFixture(
    wrongPair,
    ["servers", 1, "protocol_settings", "reality_settings", "public_key"],
    generateKeyPairSync("x25519").publicKey.export({ format: "jwk" }).x,
  );
  await generate(wrongPair, [], false);
  console.log(
    "✓ SS2022 legacy keys, explicit replacement keys, Hysteria2 obfuscation/bandwidth, TUIC options and Reality pairing survive strict offline import",
  );
  const broken = sql.replace(
    "DROP TABLE __xboard_import_guard;",
    "INSERT INTO __xboard_import_guard(value) VALUES(0); DROP TABLE __xboard_import_guard;",
  );
  await assert.rejects(
    db.batch(statements(broken).map((query) => db.prepare(query))),
    /CHECK constraint|D1_ERROR/,
  );
  assert.equal(
    required(
      await db
        .prepare("SELECT COUNT(*) AS n FROM v2_user")
        .first<{ n: number }>(),
    ).n,
    0,
  );
  assert.equal(
    required(
      await db
        .prepare(
          "SELECT COUNT(*) AS n FROM sqlite_master WHERE name='wallet_ledger'",
        )
        .first<{ n: number }>(),
    ).n,
    0,
  );
  assert.equal(
    await db
      .prepare("SELECT value FROM v2_settings WHERE key='currency'")
      .first<{ value: string }>(),
    null,
  );
  await db.batch(statements(sql).map((query) => db.prepare(query)));
  const user = await db
    .prepare("SELECT * FROM v2_user WHERE id=12")
    .first<UserFixtureRow>();
  assert.equal(required(user).email, "legacy@example.test");
  assert.equal(required(user).token, "a".repeat(32));
  assert.equal(required(user).password, fixturePassword.stdout);
  assert.equal(Object.hasOwn(required(user), "invite_user_id"), false);
  assert.equal(Object.hasOwn(required(user), "balance"), false);
  assert.equal(Object.hasOwn(required(user), "commission_balance"), false);
  assert.equal(required(user).u, 1234);
  assert.equal(required(user).d, 5678);
  assert.equal(Object.hasOwn(required(user), "service_value"), false);
  assert.equal(required(user).reset_policy, "monthly");
  assert.equal(
    required(user).reset_month,
    new Date(required(fixture.users[0]!.expired_at) * 1000).getUTCMonth() + 1,
  );
  assert.equal(
    (
      await db
        .prepare("SELECT reset_policy FROM v2_plan WHERE id=8")
        .first<{ reset_policy: string }>()
    )?.reset_policy,
    "never",
  );
  assert.equal(
    required(user).reset_day,
    new Date(required(fixture.users[0]!.expired_at) * 1000).getUTCDate(),
  );
  assert.equal(
    await db
      .prepare("SELECT code FROM v2_server WHERE id=21")
      .first<{ code: string | null }>("code"),
    fixture.servers[0]!.code,
  );
  const plan = await db
    .prepare("SELECT * FROM v2_plan WHERE id=7")
    .first<PlanFixtureRow>();
  assert.equal(required(plan).transfer_enable, 100.5 * 1073741824);
  assert.equal(required(plan).capacity_limit, 1);
  assert.equal(
    required(
      await db
        .prepare("SELECT capacity_limit FROM v2_plan WHERE id=8")
        .first<{ capacity_limit: number | null }>(),
    ).capacity_limit,
    0,
  );
  assert.equal(required(plan).content, fixture.plans[0]!.content);
  assert.deepEqual(JSON.parse(required(plan).tags), ["专线", "标准"]);
  assert.equal(
    required(
      await db
        .prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='plan_price'")
        .first<{ n: number }>(),
    ).n,
    0,
  );
  assert.equal(
    required(
      await db
        .prepare(
          "SELECT COUNT(*) n FROM sqlite_master WHERE name='wallet_ledger'",
        )
        .first<{ n: number }>(),
    ).n,
    0,
  );
  assert.equal(
    required(
      await db
        .prepare("SELECT COUNT(*) AS n FROM server_group_members")
        .first<{ n: number }>(),
    ).n,
    6,
  );
  // Apply the quota export in its own empty D1 database, preserving current counters.
  const quotaRuntime = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('ok')}}",
    d1Databases: ["DB"],
  });
  try {
    const quotaDb = await quotaRuntime.getD1Database("DB");
    await installSchema(quotaDb);
    await quotaDb.batch(
      statements(quotaSql).map((sql) => quotaDb.prepare(sql)),
    );
    assert.equal(
      required(
        await quotaDb
          .prepare("SELECT transfer_enable FROM v2_server WHERE id=21")
          .first<{ transfer_enable: number }>(),
      ).transfer_enable,
      1000,
    );
    assert.deepEqual(
      await quotaDb
        .prepare("SELECT u,d FROM node_traffic WHERE node_id=21")
        .first<{ u: number; d: number }>(),
      { u: 400, d: 600 },
    );
  } finally {
    await quotaRuntime.dispose();
  }
  const reality = JSON.parse(
    required(
      await db
        .prepare("SELECT protocol_settings FROM v2_server WHERE id=22")
        .first<{ protocol_settings: string }>(),
    ).protocol_settings,
  );
  assert.equal(reality.tls.reality_public_key, realityPair.x);
  assert.equal(reality.reality_private_key, realityPair.d);
  assert.equal(
    required(
      await db
        .prepare("SELECT rate_bps FROM v2_server WHERE id=21")
        .first<{ rate_bps: number }>(),
    ).rate_bps,
    12500,
  );
  assert.equal(
    required(
      await db
        .prepare("SELECT type FROM v2_server WHERE id=25")
        .first<{ type: string }>(),
    ).type,
    "hysteria2",
  );
  assert.equal(
    required(
      await db
        .prepare("SELECT COUNT(*) AS n FROM sessions")
        .first<{ n: number }>(),
    ).n,
    0,
  );
  assert.equal(
    required(
      await db
        .prepare(
          "SELECT COUNT(*) AS n FROM sqlite_master WHERE name='v2_order'",
        )
        .first<{ n: number }>(),
    ).n,
    0,
  );
  await assert.rejects(
    db.batch(statements(sql).map((query) => db.prepare(query))),
    /CHECK constraint|D1_ERROR/,
  );
  assert.equal(
    required(
      await db
        .prepare("SELECT COUNT(*) AS n FROM v2_user")
        .first<{ n: number }>(),
    ).n,
    2,
  );
  assert.equal(
    await db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE name='__xboard_import_guard'",
      )
      .first<{ name: string }>(),
    null,
  );
  console.log(
    "✓ Real D1 import preserves IDs/tokens, units, all six protocols and assigned entitlements; reapply rolls back",
  );

  const unknown = structuredClone(fixture);
  setFixture(unknown, ["users", 0, "telegram_id"], "123456");
  setFixture(
    unknown,
    ["servers", 0, "protocol_settings", "experimental_feature"],
    {
      secret: "never-in-report",
    },
  );
  const warning = await generate(unknown);
  assert.equal(
    warning.report.issues.some((v) => v.path.endsWith("telegram_id")),
    false,
  );
  assert.match(
    await readFile(join(warning.out, "import.sql"), "utf8"),
    /telegram_id/,
  );
  assert.ok(
    warning.report.issues.some((v) => v.path.endsWith("experimental_feature")),
  );
  assert.ok(!JSON.stringify(warning.report).includes("never-in-report"));
  const zoned = structuredClone(fixture);
  zoned.source_timezone = "Asia/Shanghai";
  assert.ok(
    (await generate(zoned)).report.issues.some(
      (v) => v.code === "reset_timezone_changed",
    ),
  );
  await generate(
    unknown,
    ["--apply", "--local", "--persist-to", persist],
    false,
  );
  await assert.rejects(stat(persist));
  const invalidCases = [
    (v: unknown) => {
      setFixture(v, ["plans", 0, "capacity_limit"], -1);
    },
    (v: unknown) => {
      setFixture(v, ["plans", 0, "capacity_limit"], 1.5);
    },
    (v: unknown) => {
      setFixture(v, ["plans", 0, "capacity_limit"], 2147483648);
    },
    (v: unknown) => {
      setFixture(v, ["users", 0, "u"], Number.MAX_SAFE_INTEGER + 1);
    },
    (v: unknown) => {
      setFixture(v, ["users", 0, "expired_at"], 1_850_000_000_000);
    },
    (v: unknown) => {
      setFixture(v, ["plans", 0, "reset_traffic_method"], 5);
    },
    (v: unknown) => {
      setFixture(
        v,
        ["users", 0, "password"],
        fixturePassword.stdout.replace("$04$", "$16$"),
      );
    },
    (v: unknown) => {
      setFixture(v, ["users", 0, "token"], "not-a-token");
    },
    (v: unknown) => {
      setFixture(v, ["users", 1, "email"], "LEGACY@example.test");
    },
    (v: unknown) => {
      setFixture(v, ["servers", 4, "protocol_settings", "obfs"], {
        open: true,
        type: "unsupported",
        password: "fixture",
      });
    },
    (v: unknown) => {
      setFixture(v, ["servers", 5, "type"], "anytls");
      setFixture(
        v,
        ["servers", 5, "protocol_settings", "padding_scheme"],
        ["invalid padding"],
      );
    },
  ];
  for (const mutate of invalidCases) {
    const value = structuredClone(fixture);
    mutate(value);
    const result = await generate(value, [], false);
    assert.ok(result.report.issues.some((v) => v.severity === "error"));
    await assert.rejects(stat(join(result.out, "import.sql")));
  }
  const oldPassword = structuredClone(fixture);
  setFixture(oldPassword, ["users", 0, "password"], "legacy-md5-not-supported");
  setFixture(oldPassword, ["users", 0, "password_algo"], "md5");
  const recover = await generate(oldPassword, ["--allow-password-reset"]);
  assert.deepEqual(recover.report.password_reset_user_ids, [12]);
  assert.ok(
    !(await readFile(join(recover.out, "import.sql"), "utf8")).includes(
      "legacy-md5-not-supported",
    ),
  );
  const argon = structuredClone(fixture);
  setFixture(
    argon,
    ["users", 0, "password"],
    "$argon2id$v=19$m=19456,t=2,p=1$" +
      Buffer.alloc(16, 3).toString("base64").replace(/=+$/, "") +
      "$" +
      Buffer.alloc(32, 4).toString("base64").replace(/=+$/, ""),
  );
  assert.deepEqual((await generate(argon)).report.issues, []);
  setFixture(
    argon,
    ["users", 0, "password"],
    argon.users[0]!.password.replace("m=19456", "m=262144"),
  );
  assert.ok(
    (await generate(argon, [], false)).report.issues.some(
      (v) => v.severity === "error",
    ),
  );
  const remote = spawnSync(
    "bun",
    [
      "run",
      "scripts/import-xboard.ts",
      "--input",
      dry.source,
      "--apply",
      "--remote",
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.notEqual(remote.status, 0);
  assert.match(remote.stderr, /remote import is intentionally unsupported/);
  console.log(
    "✓ Unsafe bytes/timestamps, missing references, unsupported protocols/hashes and remote writes are rejected; unmapped fields are reported",
  );

  await installSchema(occupied);
  await occupied.batch([
    occupied.prepare(
      "INSERT INTO v2_server_group(id,name) VALUES(1,'Existing')",
    ),
    occupied.prepare(
      "INSERT INTO v2_plan(id,group_id,name,transfer_enable) VALUES(1,1,'Existing',1073741824)",
    ),
    occupied.prepare(
      "INSERT INTO v2_user(id,email,password,uuid,token,plan_id,group_id,transfer_enable) VALUES(1,'existing@example.test','existing-hash','existing-uuid','existing-token',1,1,1073741824)",
    ),
    occupied.prepare(
      "INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES('existing-session',1,unixepoch(),unixepoch()+3600)",
    ),
  ]);
  const before = await occupied
    .prepare("SELECT * FROM v2_user WHERE id=1")
    .first<UserFixtureRow>();
  await assert.rejects(
    occupied.batch(statements(sql).map((query) => occupied.prepare(query))),
    /CHECK constraint/,
  );
  assert.deepEqual(
    await occupied
      .prepare("SELECT * FROM v2_user WHERE id=1")
      .first<UserFixtureRow>(),
    before,
  );
  assert.equal(
    required(
      await occupied
        .prepare("SELECT COUNT(*) AS n FROM sessions")
        .first<{ n: number }>(),
    ).n,
    1,
  );
  assert.equal(
    required(
      await occupied
        .prepare("SELECT COUNT(*) AS n FROM audit_log")
        .first<{ n: number }>(),
    ).n,
    0,
  );
  assert.equal(
    await occupied
      .prepare(
        "SELECT name FROM sqlite_master WHERE name='__xboard_import_guard'",
      )
      .first<{ name: string }>(),
    null,
  );
  assert.deepEqual(
    (await occupied.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  console.log(
    "✓ import into an occupied fresh baseline fails atomically without changing accounts, entitlements, sessions or audit history",
  );
  await mf.dispose();
  mf = undefined;

  wrangler(["migrations", "apply", "DB"]);
  const applied = await generate(fixture, [
    "--apply",
    "--local",
    "--persist-to",
    persist,
  ]);
  assert.equal(
    JSON.parse(await readFile(join(applied.out, "apply-result.json"), "utf8"))
      .status,
    "applied_local",
  );
  const appliedSummary = JSON.parse(
    await readFile(join(applied.out, "apply-result.json"), "utf8"),
  );
  assert.equal(appliedSummary.source_units.user_traffic, "bytes");
  assert.equal(appliedSummary.counts.excluded_fields.balance, 2);
  const inspected = wrangler([
    "execute",
    "DB",
    "--command",
    "SELECT COUNT(*) AS n FROM v2_user",
    "--json",
  ]);
  assert.equal(JSON.parse(inspected.stdout)[0].results[0].n, 2);
  await generate(
    fixture,
    ["--apply", "--local", "--persist-to", persist],
    false,
  );
  const afterReplay = wrangler([
    "execute",
    "DB",
    "--command",
    "SELECT COUNT(*) AS n FROM audit_log",
    "--json",
  ]);
  assert.equal(JSON.parse(afterReplay.stdout)[0].results[0].n, 1);
  console.log(
    "✓ Explicit --apply --local executes one atomic Wrangler batch only against a temporary empty database; nonempty databases are refused",
  );
  console.log(
    "Offline migration checks passed. Only isolated temporary databases were used.",
  );
} finally {
  if (mf) await mf.dispose();
  await rm(temporary, { recursive: true, force: true });
}
