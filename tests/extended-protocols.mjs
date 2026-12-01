import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { statements } from "./sql.mjs";
import { seedSite } from "./site-fixture.mjs";

const temp = await mkdtemp(join(tmpdir(), "xboard-extended-protocols-"));
const build = fileURLToPath(new URL("../build/worker/", import.meta.url));
const files = (await readdir(build)).filter((name) =>
  /\.(js|mjs|wasm)$/.test(name),
);
const entry = files.find((name) => /^index\.(m?js)$/.test(name));
assert.ok(entry, "Build Worker first");
const nodeToken = randomBytes(32).toString("hex"),
  adminToken = randomBytes(32).toString("hex"),
  userToken = randomBytes(32).toString("hex");
const mf = new Miniflare({
  modulesRoot: build,
  modules: [
    { type: "ESModule", path: join(build, entry) },
    ...files
      .filter((name) => name !== entry)
      .map((name) => ({
        type: name.endsWith(".wasm") ? "CompiledWasm" : "ESModule",
        path: join(build, name),
      })),
  ],
  compatibilityDate: "2026-11-17",
  d1Persist: temp,
  d1Databases: ["DB"],
  kvNamespaces: ["CACHE"],
  bindings: {
    ENVIRONMENT: "development",
    NODE_TOKEN: nodeToken,
  },
  outboundService: () => {
    throw new Error("Protocol regression forbids external calls");
  },
});
async function request(path, body, token, expected = 200) {
  const response = await mf.dispatchFetch("https://api.test" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: "Bearer " + token } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  assert.equal(response.status, expected, path + ": " + text);
  return text ? JSON.parse(text) : null;
}
try {
  const d = await mf.getD1Database("DB");
  const run = (sql, ...v) =>
      d
        .prepare(sql)
        .bind(...v)
        .run(),
    one = (sql, ...v) =>
      d
        .prepare(sql)
        .bind(...v)
        .first();
  const all = async (sql, ...v) =>
    (
      await d
        .prepare(sql)
        .bind(...v)
        .all()
    ).results;
  const migrationRoot = new URL(
    "../packages/database/migrations/",
    import.meta.url,
  );
  const migrationFiles = (await readdir(migrationRoot))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const name of migrationFiles)
    await d.batch(
      statements(await readFile(new URL(name, migrationRoot), "utf8")).map(
        (sql) => d.prepare(sql),
      ),
    );
  await seedSite(d, { allowed_origins: ["https://panel.test"] });
  await run(
    "INSERT INTO v2_server_group(id,name) VALUES(1,'Extended'),(2,'Other')",
  );
  await run(
    `INSERT INTO v2_plan(id,name,group_id,transfer_enable) VALUES(1,'Fixture',1,1000000)`,
  );
  const uuid = randomUUID(),
    subscription = randomBytes(32).toString("hex");
  for (const [id, token] of [
    [1, adminToken],
    [2, userToken],
  ]) {
    await run(
      "INSERT INTO v2_user(id,email,password,uuid,token,is_admin,plan_id,group_id,transfer_enable,expired_at) VALUES(?,?,?,?,?,?,1,1,1000000,unixepoch()+86400)",
      id,
      `extended${id}@example.test`,
      "unused",
      id === 2 ? uuid : randomUUID(),
      id === 2 ? subscription : randomBytes(32).toString("hex"),
      +(id === 1),
    );
    await run(
      "INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,unixepoch(),unixepoch()+3600)",
      createHash("sha256").update(token).digest("hex"),
      id,
    );
  }
  await run(
    "INSERT INTO v2_server_machine(id,name,token_hash) VALUES(1,'Machine',?)",
    "a".repeat(64),
  );
  await run(
    "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids,machine_id) VALUES(1,'Historical','vmess','127.0.0.1',443,443,'[1]',1)",
  );
  await run(
    "INSERT INTO node_status(node_id,last_seen_at,status_json) VALUES(1,unixepoch(),'{\"cpu\":10}')",
  );
  await run(
    "INSERT INTO traffic_batch(node_id,batch_id,payload_hash,created_at,ingest_owner) VALUES(1,'historical','hash',unixepoch(),'owner')",
  );
  await run(
    "INSERT INTO traffic_event(node_id,batch_id,user_id,raw_u,raw_d,billed_u,billed_d,created_at) VALUES(1,'historical',2,5,9,5,9,unixepoch())",
  );
  await run(
    "INSERT INTO online_device(node_id,user_id,ip,seen_at) VALUES(1,2,'192.0.2.1',unixepoch())",
  );
  await run(
    "INSERT INTO node_online_connection(node_id,user_id,connections,seen_at) VALUES(1,2,3,unixepoch())",
  );
  await run(
    "INSERT INTO node_metrics(node_id,metrics_json,updated_at) VALUES(1,'{\"uptime\":3}',unixepoch())",
  );
  await run(
    "INSERT INTO node_report_batch(node_id,report_id,payload_hash,ingest_owner,created_at) VALUES(1,'historical','hash','owner',unixepoch())",
  );
  const tables = [
    "v2_server",
    "server_group_members",
    "node_status",
    "traffic_batch",
    "traffic_event",
    "user_traffic_daily",
    "online_device",
    "node_online_connection",
    "node_metrics",
    "node_report_batch",
    "v2_server_machine",
    "v2_user",
    "revisions",
  ];
  const snapshot = async () =>
    Object.fromEntries(
      await Promise.all(
        tables.map(async (table) => [
          table,
          await all(`SELECT * FROM ${table} ORDER BY 1`),
        ]),
      ),
    );
  const before = await snapshot();
  await assert.rejects(
    d.batch([
      d.prepare("UPDATE v2_server SET group_ids='[2]' WHERE id=1"),
      d.prepare(
        "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids) VALUES(99,'Unsupported','hysteria','127.0.0.1',443,443,'[1]')",
      ),
    ]),
    /CHECK/,
  );
  assert.deepEqual(
    await snapshot(),
    before,
    "A rejected protocol must roll back node memberships, cache revision and the entire batch",
  );
  assert.deepEqual(await all("PRAGMA foreign_key_check"), []);
  const revision = (await one("SELECT value FROM revisions WHERE key='nodes'"))
    .value;
  await run("UPDATE v2_server SET group_ids='[2]' WHERE id=1");
  assert.equal(
    (await one("SELECT group_id FROM server_group_members WHERE server_id=1"))
      .group_id,
    2,
  );
  assert.equal(
    (await one("SELECT value FROM revisions WHERE key='nodes'")).value,
    revision + 1,
  );
  await run(
    "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids) VALUES(99,'New','anytls','127.0.0.1',443,443,'[1]')",
  );
  assert.equal(
    (await one("SELECT group_id FROM server_group_members WHERE server_id=99"))
      .group_id,
    1,
  );
  await assert.rejects(
    run("DELETE FROM v2_server WHERE id=99"),
    /node_archive_required/,
  );
  await run(
    "UPDATE v2_server SET enabled=0,show=0,deleted_at=unixepoch() WHERE id=99",
  );
  assert.equal(
    (await one("SELECT value FROM revisions WHERE key='nodes'")).value,
    revision + 3,
  );
  await assert.rejects(
    run(
      "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids) VALUES(2,'Bad','madeup','127.0.0.1',443,443,'[1]')",
    ),
    /CHECK/,
  );
  console.log(
    "✓ fresh D1 protocol constraints and batch rollback preserve node/traffic/telemetry/machine data, memberships and revision invariants",
  );
  {
    const A = "/api/v2/admin/server/manage/save";
    const any = {
      id: 2,
      name: "AnyTLS",
      type: "anytls",
      host: "127.0.0.1",
      port: 1443,
      server_port: 2443,
      group_ids: [1],
      protocol_settings: {
        tls: { enabled: true },
        anytls: {
          padding_scheme: [
            "stop=8",
            "0=30-30",
            "1=100-400",
            "2=400-500,c,500-1000",
          ],
        },
      },
    };
    const naive = {
      ...any,
      id: 3,
      name: "Naive",
      type: "naive",
      protocol_settings: { tls: { enabled: true } },
    };
    await request(A, any, userToken, 403);
    await request(A, any, adminToken);
    await request(A, naive, adminToken);
    await request(A, { ...any, id: 4, type: "mieru" }, adminToken, 422);
    for (const [type, protocol_settings] of [
      ["anytls", { tls: { enabled: false } }],
      ["anytls", { tls: { enabled: true }, transport: { kind: "ws" } }],
      [
        "anytls",
        {
          tls: { enabled: true },
          anytls: { padding_scheme: ["stop=8", "0=900-4"] },
        },
      ],
      ["vmess", { anytls: { padding_scheme: ["stop=8", "0=30-30"] } }],
      ["naive", { tls: { enabled: true, insecure: true } }],
      ["naive", { tls: { enabled: true, alpn: ["h2"] } }],
      ["naive", { tls: { enabled: true, fingerprint: "chrome" } }],
      ["naive", { tls: { enabled: true }, transport: { kind: "grpc" } }],
    ])
      await request(A, { ...any, type, protocol_settings }, adminToken, 422);
    for (const version of ["/api/v1/server/UniProxy", "/api/v2/server"]) {
      const config = await request(
        version + "/config?node_id=2&token=" + nodeToken,
      );
      assert.equal(config.protocol, "anytls");
      assert.deepEqual(
        config.padding_scheme,
        any.protocol_settings.anytls.padding_scheme,
      );
      const nc = await request(
        version + "/config?node_id=3&token=" + nodeToken,
      );
      assert.equal(nc.protocol, "naive");
      assert.equal(nc.tls, 1);
      const users = await request(
        version + "/user?node_id=3&token=" + nodeToken,
      );
      assert.equal(users.users.find((user) => user.id === 2).uuid, uuid);
    }
    const formats = {
      sing_box: 2,
      clash: 1,
      surge: 1,
      quantumult_x: 1,
      base64: 2,
    };
    for (const [flag, count] of Object.entries(formats)) {
      const response = await mf.dispatchFetch(
        `https://api.test/api/v1/client/subscribe?token=${subscription}&flag=${flag}`,
      );
      const body = await response.text();
      assert.equal(response.status, 200, body);
      if (flag === "sing_box") {
        const json = JSON.parse(body),
          nodes = json.outbounds.slice(2);
        assert.equal(nodes.length, count);
        assert.deepEqual(
          nodes.map((node) => node.type),
          ["anytls", "naive"],
        );
        assert.equal(nodes[1].username, uuid);
        assert.equal(nodes[1].password, uuid);
        assert.equal(nodes[1].tls.insecure, undefined);
      } else if (flag === "clash") {
        const json = JSON.parse(body);
        assert.equal(json.proxies.length, count);
        assert.equal(json.proxies[0].type, "anytls");
      } else if (flag === "base64") {
        const links = Buffer.from(body, "base64").toString().split("\n");
        assert.equal(links.length, count);
        assert.match(links[0], /^anytls:\/\//);
        assert.match(links[1], /^naive\+https:\/\//);
      } else if (flag === "quantumult_x")
        assert.match(Buffer.from(body, "base64").toString(), /^anytls=/);
      else assert.match(body, / = anytls,/);
    }
    console.log(
      "✓ admin validation, V1/V2 native configs/users, five subscription capability filters and Naive credentials",
    );
    const filtered = await mf.dispatchFetch(
      `https://api.test/api/v1/client/subscribe?token=${subscription}&flag=sing_box&types=naive`,
    );
    assert.equal(JSON.parse(await filtered.text()).outbounds[2].type, "naive");
    await request(A, { ...any, name: "AnyTLS refreshed" }, adminToken);
    const refreshed = await mf.dispatchFetch(
      `https://api.test/api/v1/client/subscribe?token=${subscription}&flag=clash`,
    );
    assert.match(await refreshed.text(), /AnyTLS refreshed/);
    assert.deepEqual(await all("PRAGMA foreign_key_check"), []);
    console.log(
      "✓ extended protocol filtering and node-edit cache invalidation",
    );
  }
} finally {
  await mf.dispose();
  await rm(temp, { recursive: true, force: true });
}
