import type {
  GeneratedKeys,
  NodeConfiguration,
  NodeUser,
} from "./protocol-fixtures.ts";
import type { SubscriptionNode } from "../packages/contracts/src/index.ts";
import { required } from "./test-types.ts";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Miniflare } from "miniflare";
import { installSchema } from "./sql.ts";
import { seedSite } from "./site-fixture.ts";
import {
  initSync,
  ss2022_user_key,
} from "../packages/wasm/generated/xboard_wasm.js";

initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const build = fileURLToPath(new URL("../build/worker/", import.meta.url));
const files = (await readdir(build)).filter((n) => /\.(js|mjs|wasm)$/.test(n));
const entry = files.find((n) => n === "index.js" || n === "index.mjs");
assert.ok(entry, "Run bun run check:bundle");
const temp = await mkdtemp(join(tmpdir(), "xboard-protocols-"));
const nodeToken = randomBytes(32).toString("hex"),
  adminToken = randomBytes(32).toString("hex"),
  userToken = randomBytes(32).toString("hex"),
  outsideToken = randomBytes(32).toString("hex");
const uuid = randomUUID(),
  subToken = randomBytes(32).toString("hex");
const mf = new Miniflare({
  d1Persist: temp,
  modulesRoot: build,
  modules: [
    { type: "ESModule", path: join(build, entry) },
    ...files
      .filter((n) => n !== entry)
      .map((n) => ({
        type: n.endsWith("wasm") ? "CompiledWasm" : "ESModule",
        path: join(build, n),
      })),
  ],
  compatibilityDate: "2026-11-17",
  d1Databases: ["DB"],
  kvNamespaces: ["CACHE"],
  bindings: {
    ENVIRONMENT: "development",
    NODE_TOKEN: nodeToken,
  },
  outboundService: () => {
    throw new Error("Protocol tests prohibit external network");
  },
});
const admin = "/api/v2/admin/server/manage";
async function request(path: string, token = adminToken, data?: unknown) {
  return mf.dispatchFetch("https://api.test" + path, {
    method: data === undefined ? "GET" : "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
}
async function api<T = unknown>(
  path: string,
  token = adminToken,
  data?: unknown,
  expected = 200,
) {
  const r = await request(path, token, data),
    body = (await r.json()) as { data: T };
  assert.equal(r.status, expected, path + ": " + JSON.stringify(body));
  return body.data;
}
const nodePath = (id: number, action: string) =>
  `/api/v1/server/UniProxy/${action}?node_id=${id}`;
try {
  const d = await mf.getD1Database("DB"),
    run = (sql: string, ...values: import("./test-types.ts").SqlValue[]) =>
      d
        .prepare(sql)
        .bind(...values)
        .run();
  await installSchema(d);
  await seedSite(d);
  await run(
    "INSERT INTO v2_server_group(id,name) VALUES(1,'Authorized'),(2,'Other')",
  );
  await run(
    "INSERT INTO v2_plan(id,group_id,name,transfer_enable) VALUES(1,1,'Protocol',1000000)",
  );
  for (const [index, token] of [
    adminToken,
    userToken,
    outsideToken,
  ].entries()) {
    await run(
      "INSERT INTO v2_user(id,email,password,uuid,token,is_admin,plan_id,group_id,transfer_enable,expired_at) VALUES(?,?,?,?,?,?,1,?,1000000,unixepoch()+86400)",
      index + 1,
      `protocol${index}@example.test`,
      "unused",
      index === 1 ? uuid : randomUUID(),
      index === 1 ? subToken : randomBytes(32).toString("hex"),
      +(index === 0),
      index === 2 ? 2 : 1,
    );
    await run(
      "INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,unixepoch(),unixepoch()+3600)",
      createHash("sha256").update(token).digest("hex"),
      index + 1,
    );
  }
  await api<GeneratedKeys>(
    admin + "/generateKey",
    userToken,
    { kind: "reality" },
    403,
  );
  await api(
    admin + "/generateKey",
    adminToken,
    { kind: "ss2022", cipher: "2022-blake3-chacha20-poly1305" },
    422,
  );
  const reality = await api<GeneratedKeys>(admin + "/generateKey", adminToken, {
    kind: "reality",
  });
  assert.match(reality.short_id, /^[a-f0-9]{16}$/);
  const independent = createPrivateKey({
    key: Buffer.concat([
      Buffer.from("302e020100300506032b656e04220420", "hex"),
      Buffer.from(reality.private_key, "base64url"),
    ]),
    format: "der",
    type: "pkcs8",
  });
  assert.equal(
    createPublicKey(independent).export({ format: "jwk" }).x,
    reality.public_key,
  );
  assert.equal(
    required(
      await d
        .prepare("SELECT COUNT(*) AS n FROM v2_server")
        .first<{ n: number }>(),
    ).n,
    0,
    "Key generation must not mutate nodes",
  );
  const node = <T>(id: number, type: string, settings: T) => ({
    name: "Protocol " + id,
    type,
    host: "127.0.0.1",
    port: 30000 + id,
    server_port: 30000 + id,
    group_ids: [1],
    protocol_settings: settings,
  });
  const tls = {
    enabled: true,
    server_name: "localhost",
    insecure: false,
    alpn: ["h3"],
  };
  const keys = [];
  for (const [index, cipher] of [
    "2022-blake3-aes-128-gcm",
    "2022-blake3-aes-256-gcm",
  ].entries()) {
    const generated = await api<GeneratedKeys>(
      admin + "/generateKey",
      adminToken,
      {
        kind: "ss2022",
        cipher,
      },
    );
    const size = index === 0 ? 16 : 32;
    assert.equal(Buffer.from(generated.server_key, "base64").length, size);
    keys.push(generated.server_key);
    assert.equal(
      ss2022_user_key(cipher, uuid),
      Buffer.from(uuid.slice(0, size), "utf8").toString("base64"),
      "WASM must match independent Xboard string-prefix derivation",
    );
    await api(
      admin + "/save",
      adminToken,
      node(index + 1, "shadowsocks", { cipher, ss2022: generated }),
    );
    const config = (await (
      await request(nodePath(index + 1, "config"), nodeToken)
    ).json()) as NodeConfiguration;
    assert.equal(config.server_key, generated.server_key);
    assert.equal(config.cipher, cipher);
    const users = (await (
      await request(nodePath(index + 1, "user"), nodeToken)
    ).json()) as { users: NodeUser[] };
    assert.equal(
      required(users.users.find((v) => v.id === 2)).uuid,
      uuid,
      "Node API retains canonical UUID for Xboard-Node derivation",
    );
    assert.ok(!users.users.some((v) => v.id === 3));
  }
  const hy = {
    obfs: { enabled: true, password: "secret+&=#混淆" },
    up_mbps: 25,
    down_mbps: 100,
    ports: "",
    hop_interval: 30,
  };
  const tuic = { congestion_control: "new_reno", udp_relay_mode: "quic" };
  await api(
    admin + "/save",
    adminToken,
    node(3, "hysteria2", { tls, hysteria2: hy }),
  );
  await api(admin + "/save", adminToken, node(4, "tuic", { tls, tuic }));
  const hyConfig = (await (
    await request(nodePath(3, "config"), nodeToken)
  ).json()) as NodeConfiguration;
  assert.equal(hyConfig.obfs, "salamander");
  assert.equal(hyConfig["obfs-password"], hy.obfs.password);
  assert.equal(hyConfig.up_mbps, 25);
  assert.equal(hyConfig.down_mbps, 100);
  const tuicConfig = (await (
    await request(nodePath(4, "config"), nodeToken)
  ).json()) as NodeConfiguration;
  assert.equal(tuicConfig.congestion_control, tuic.congestion_control);
  assert.equal(tuicConfig.udp_relay_mode, undefined);
  const realNode = node(5, "vless", {
    tls: {
      enabled: true,
      server_name: "example.test",
      reality_public_key: reality.public_key,
      reality_short_id: reality.short_id,
      fingerprint: "chrome",
    },
    reality_private_key: reality.private_key,
    flow: "xtls-rprx-vision",
  });
  await api(admin + "/save", adminToken, realNode);
  const mismatch = structuredClone(realNode);
  mismatch.protocol_settings.tls.reality_public_key = (
    await api<GeneratedKeys>(admin + "/generateKey", adminToken, {
      kind: "reality",
    })
  ).public_key;
  await api(admin + "/save", adminToken, mismatch, 422);
  const publicNodes = await api<SubscriptionNode[]>(
    "/api/v1/user/server/fetch",
    userToken,
  );
  assert.equal(publicNodes.length, 5);
  assert.ok(!JSON.stringify(publicNodes).includes(reality.private_key));
  assert.deepEqual(await api("/api/v1/user/server/fetch", outsideToken), []);
  assert.deepEqual(required(publicNodes.find((v) => v.id === 3)).hysteria2, hy);
  for (const format of ["clash", "sing-box"]) {
    const response = await request(
      `/api/v1/client/subscribe?token=${subToken}&flag=${format}`,
      userToken,
    );
    assert.equal(response.status, 200);
    const text = await response.text(),
      profile = JSON.parse(text),
      nodes = format === "clash" ? profile.proxies : profile.outbounds.slice(2);
    assert.ok(!text.includes(reality.private_key));
    assert.equal(
      nodes[0].password,
      keys[0] + ":" + Buffer.from(uuid.slice(0, 16)).toString("base64"),
    );
    assert.equal(
      nodes[1].password,
      keys[1] + ":" + Buffer.from(uuid.slice(0, 32)).toString("base64"),
    );
    assert.equal(
      format === "clash" ? nodes[2]["obfs-password"] : nodes[2].obfs.password,
      hy.obfs.password,
    );
    assert.equal(
      format === "clash" ? nodes[3]["udp-relay-mode"] : nodes[3].udp_relay_mode,
      "quic",
    );
  }
  const uriResponse = await request(
    `/api/v1/client/subscribe?token=${subToken}&flag=base64`,
    userToken,
  );
  const uris = Buffer.from(await uriResponse.text(), "base64")
    .toString()
    .split("\n");
  const ss = new URL(uris[0]);
  assert.equal(decodeURIComponent(ss.username), "2022-blake3-aes-128-gcm");
  assert.equal(
    decodeURIComponent(ss.password),
    keys[0] + ":" + Buffer.from(uuid.slice(0, 16)).toString("base64"),
  );
  assert.equal(
    new URL(uris[2]).searchParams.get("obfs-password"),
    hy.obfs.password,
  );
  assert.equal(new URL(uris[2]).searchParams.has("upmbps"), false);
  assert.equal(new URL(uris[2]).searchParams.has("downmbps"), false);
  for (const flag of ["surge", "quantumult_x"])
    assert.equal(
      (
        await request(
          `/api/v1/client/subscribe?token=${subToken}&flag=${flag}`,
          userToken,
        )
      ).status,
      422,
      "Unsupported client must not silently weaken SS2022",
    );
  console.log(
    "✓ Native X25519 key pairs, admin-only generation, SS2022 user derivation, UniProxy fields, tenant isolation and all subscription encodings",
  );

  const invalid = [
    node(6, "mieru", {}),
    node(6, "shadowsocks", { mieru: {} }),
    // Match Rust's byte/control limits before accepting a configuration that would break subscriptions.
    { ...node(6, "vmess", {}), host: "域".repeat(100) + ".test" },
    node(6, "vmess", {
      transport: { kind: "ws", path: "/" + "路".repeat(700) },
    }),
    node(6, "vmess", { transport: { kind: "ws", path: "/bad\u0085control" } }),
    node(6, "shadowsocks", {
      cipher: "2022-blake3-aes-128-gcm",
      ss2022: { server_key: keys[1] },
    }),
    node(6, "shadowsocks", {
      cipher: "2022-blake3-aes-128-gcm",
      ss2022: { server_key: keys[0]!.replaceAll("=", "") },
    }),
    node(6, "shadowsocks", { cipher: "2022-blake3-chacha20-poly1305" }),
    node(6, "vmess", { ss2022: { server_key: keys[0] } }),
    node(6, "hysteria2", {
      tls,
      hysteria2: { ...hy, obfs: { enabled: true, password: "" } },
    }),
    node(6, "hysteria2", {
      tls,
      hysteria2: { ...hy, obfs: { enabled: true, password: "汉".repeat(100) } },
    }),
    node(6, "hysteria2", {
      tls,
      hysteria2: {
        ...hy,
        obfs: { enabled: true, password: "bad\u0085control" },
      },
    }),
    node(6, "hysteria2", { tls, hysteria2: { ...hy, up_mbps: 100001 } }),
    node(6, "vmess", { hysteria2: hy }),
    node(6, "tuic", { tls, tuic: { ...tuic, congestion_control: "unknown" } }),
    node(6, "trojan", { tls, tuic }),
  ];
  for (const invalidNode of invalid)
    await api(admin + "/save", adminToken, invalidNode, 422);
  // Updating configuration must switch KV keys even when requests repeat in another isolate.
  const rotated = await api<GeneratedKeys>(admin + "/generateKey", adminToken, {
    kind: "ss2022",
    cipher: "2022-blake3-aes-128-gcm",
  });
  await api(admin + "/save", adminToken, {
    ...node(1, "shadowsocks", {
      cipher: "2022-blake3-aes-128-gcm",
      ss2022: rotated,
    }),
    ...(await d
      .prepare("SELECT id,revision FROM v2_server WHERE name='Protocol 1'")
      .first()),
  });
  const updated = JSON.parse(
    await (
      await request(
        `/api/v1/client/subscribe?token=${subToken}&flag=clash`,
        userToken,
      )
    ).text(),
  );
  assert.ok(updated.proxies[0].password.startsWith(rotated.server_key + ":"));
  assert.ok(!updated.proxies[0].password.includes(keys[0]));
  assert.ok(
    !JSON.stringify(
      (await d.prepare("SELECT detail FROM audit_log").all()).results,
    ).includes(rotated.server_key),
  );
  console.log(
    "✓ Malformed/wrong-protocol settings rejected, private keys excluded, KV invalidation after key rotation and key-free audit logs",
  );
} finally {
  await mf.dispose();
  await rm(temp, { recursive: true, force: true });
}
console.log("Extended protocol integration checks passed.");
