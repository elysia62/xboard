import { readJson, type Sip008Document } from "./protocol-fixtures.ts";
import type { SubscriptionNode } from "../packages/contracts/src/index.ts";
import { required } from "./test-types.ts";
import type { AdminNode, UserCredential } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { A, U, harness, nodeEditInput } from "./harness.ts";
import {
  initSync,
  generate_subscription,
} from "../packages/wasm/generated/xboard_wasm.js";

initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const h = await harness(4),
  base = A + "/server/manage";
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const list = () => h.api<AdminNode[]>(base + "/getNodes?all=1", 1);
const create = async (name: string, fields = {}) => {
  await h.api(base + "/save", 1, {
    name,
    type: "shadowsocks",
    host: "ss.example.test",
    port: 8388,
    server_port: 8888,
    group_ids: [1],
    ...fields,
  });
  return required((await list()).find((n) => n.name === name));
};
const update = async (id: number, fields: Record<string, unknown>) => {
  const n = required((await list()).find((n) => n.id === id));
  await h.api(base + "/save", 1, {
    ...nodeEditInput(n),
    ...fields,
    request_id: randomUUID(),
  });
};
try {
  await h.grant(2);
  await h.grant(3, { group_id: 2 });
  const user = required(
    await h.one<UserCredential>("SELECT * FROM v2_user WHERE id=2"),
  );
  const sub = (query = "flag=shadowsocks", headers = {}, token = user.token) =>
    h.mf.dispatchFetch(
      `https://api.test/api/v1/client/subscribe?token=${token}&${query}`,
      { headers },
    );
  const plain = await create('东京 "一号" 😀', { host: "2001:db8::1" });
  const plugin = await create("Plugin", {
    protocol_settings: {
      cipher: "chacha20-ietf-poly1305",
      sip003: {
        enabled: true,
        host: "ws.example.test",
        path: "/ws;a=b",
        tls: true,
        mux: false,
      },
    },
  });
  const alias = await create("Alias", {
    parent_id: plain.id,
    parent_revision: plain.revision,
  });
  await create("Other protocol", { type: "vless" });
  await create("SS2022", {
    protocol_settings: {
      cipher: "2022-blake3-aes-128-gcm",
      ss2022: { server_key: Buffer.alloc(16, 7).toString("base64") },
    },
  });
  const hidden = await create("Different group", { group_ids: [2] });
  for (const n of [plain, plugin, alias, hidden])
    assert.match(n.subscription_id, uuidPattern);
  assert.notEqual(plain.subscription_id, alias.subscription_id);
  const first = await sub();
  assert.equal(first.status, 200);
  assert.equal(
    first.headers.get("content-type"),
    "application/json; charset=utf-8",
  );
  assert.match(
    required(first.headers.get("content-disposition")),
    /subscription\.json/,
  );
  assert.equal(first.headers.get("cache-control"), "private, no-store");
  assert.equal(first.headers.get("x-subscription-skipped"), "2");
  const etag = first.headers.get("etag"),
    body = await readJson<Sip008Document>(first);
  assert.equal(body.version, 1);
  assert.equal(body.bytes_used, 0);
  assert.equal(body.bytes_remaining, user.transfer_enable);
  assert.equal(body.servers.length, 3);
  assert.deepEqual(body.servers[0], {
    id: plain.subscription_id,
    remarks: plain.name,
    server: "2001:db8::1",
    server_port: 8388,
    password: user.uuid,
    method: "aes-128-gcm",
  });
  assert.equal(required(body.servers[1]).plugin, "v2ray-plugin");
  assert.equal(
    required(body.servers[1]).plugin_opts,
    "mode=websocket;host=ws.example.test;path=/ws\\;a\\=b;mux=0;tls",
  );
  assert.equal(
    body.servers.some((s) => s.id === hidden.subscription_id),
    false,
  );
  for (const query of ["flag=sip008", "format=shadowsocks", "flag=SHADOWSOCKS"])
    assert.deepEqual(await (await sub(query)).json(), body);
  const unchanged = await sub(undefined, { "if-none-match": `W/${etag}` });
  assert.equal(unchanged.status, 304);
  assert.equal(await unchanged.text(), "");

  // Both WASM builds use the same public identifiers and server rendering.
  const nodes = await h.api<SubscriptionNode[]>(U + "/server/fetch", 2);
  const rendered = JSON.parse(
    generate_subscription(
      JSON.stringify({
        format: "shadowsocks",
        credential: user.uuid,
        nodes,
      }),
    ),
  );
  assert.equal(rendered.content_type, "application/json");
  assert.deepEqual(JSON.parse(rendered.content).servers, body.servers);
  assert.equal(rendered.warnings.length, 2);

  // Real traffic changes neither the static node list nor config_version.
  const revision = required(
    await h.one("SELECT value FROM revisions WHERE key='nodes'"),
  );
  const report = await h.mf.dispatchFetch(
    `https://api.test/api/v2/server/report?token=${h.nodeToken}&node_id=${plain.id}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-report-id": randomUUID(),
      },
      body: JSON.stringify({ traffic: { 2: [123, 456] } }),
    },
  );
  assert.equal(report.status, 200, await report.text());
  assert.equal(
    required(
      await h.one<UserCredential>(
        "SELECT config_version FROM v2_user WHERE id=2",
      ),
    ).config_version,
    user.config_version,
  );
  assert.deepEqual(
    required(await h.one("SELECT value FROM revisions WHERE key='nodes'")),
    revision,
  );
  const changed = await sub(undefined, { "if-none-match": etag });
  assert.equal(changed.status, 200);
  const changedEtag = changed.headers.get("etag"),
    usage = await readJson<Sip008Document>(changed);
  assert.notEqual(changedEtag, etag);
  assert.equal(usage.bytes_used, 579);
  assert.equal(usage.bytes_remaining, user.transfer_enable - 579);
  assert.deepEqual(usage.servers, body.servers);
  assert.equal(
    (await sub(undefined, { "if-none-match": changedEtag })).status,
    304,
  );
  const kv = await h.mf.getKVNamespace("CACHE");
  for (const { name } of (await kv.list()).keys) {
    if (!name.startsWith("subscription:")) continue;
    const entry = (await kv.get(name, "json")) as {
      output: { content: string };
    };
    assert.equal(
      Object.hasOwn(JSON.parse(entry.output.content), "bytes_used"),
      false,
    );
  }

  const filtered = await readJson<Sip008Document>(
    await sub("flag=sip008&filter=Plugin"),
  );
  assert.deepEqual(filtered.servers, [body.servers[1]]);
  assert.equal((await sub("flag=shadowsocks&types=vless")).status, 422);
  assert.equal((await sub("flag=shadowsocks&filter=SS2022")).status, 422);
  assert.equal(
    (await sub("flag=shadowsocks&exclude=Plugin|Alias|东京")).status,
    422,
  );
  assert.equal(
    (await sub(undefined, { "if-none-match": changedEtag }, "f".repeat(64)))
      .status,
    403,
  );
  const outside = required(
    await h.one<UserCredential>("SELECT token FROM v2_user WHERE id=3"),
  );
  assert.deepEqual(
    (
      await readJson<Sip008Document>(await sub(undefined, {}, outside.token))
    ).servers.map((s) => s.id),
    [hidden.subscription_id],
  );

  await update(plain.id, { name: "Renamed", host: "renamed.example.test" });
  const renamed = await sub(undefined, { "if-none-match": changedEtag });
  assert.equal(renamed.status, 200);
  const renamedBody = await readJson<Sip008Document>(renamed);
  assert.equal(required(renamedBody.servers[0]).id, plain.subscription_id);
  assert.equal(required(renamedBody.servers[0]).server, "renamed.example.test");
  assert.equal(required(renamedBody.servers[0]).remarks, "Renamed");
  const current = required((await list()).find((n) => n.id === plain.id));
  await h.api(base + "/copy", 1, {
    id: plain.id,
    revision: current.revision,
    name: "Copy",
    request_id: randomUUID(),
  });
  const ids = (await list()).map((n) => n.subscription_id);
  assert.equal(new Set(ids).size, ids.length);
  await assert.rejects(
    h.run(
      "UPDATE v2_server SET subscription_id=? WHERE id=?",
      randomUUID(),
      plain.id,
    ),
    /immutable_node_subscription_id/,
  );
  await assert.rejects(
    h.run(
      "INSERT INTO v2_server(subscription_id,name,type,host,port,server_port,group_ids) VALUES('invalid','Bad','shadowsocks','bad.test',8388,8388,'[1]')",
    ),
  );
  await assert.rejects(
    h.run(
      "INSERT INTO v2_server(subscription_id,name,type,host,port,server_port,group_ids) VALUES(?,'Duplicate','shadowsocks','bad.test',8388,8388,'[1]')",
      plain.subscription_id,
    ),
  );

  // Cache and conditional requests must still enforce live authorization.
  await h.run("UPDATE v2_user SET u=transfer_enable,d=0 WHERE id=2");
  assert.equal(
    (await sub(undefined, { "if-none-match": changedEtag })).status,
    403,
  );
  await h.run("UPDATE v2_user SET u=0,banned=1 WHERE id=2");
  assert.equal((await sub(undefined, { "if-none-match": "*" })).status, 403);
  console.log(
    "SIP008: stable identities, plugin settings, browser WASM parity, usage/cache/ETag and authorization passed",
  );
} finally {
  await h.dispose();
}
