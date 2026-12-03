import { readJson } from "./protocol-fixtures.ts";
import type {
  ClashDocument,
  SingDocument,
  NodeConfiguration,
} from "./protocol-fixtures.ts";
import type { SubscriptionNode } from "../packages/contracts/src/index.ts";
import { required } from "./test-types.ts";
import type {
  AdminNode,
  GeneratedKeys,
  UserCredential,
} from "./protocol-fixtures.ts";
import { upstreamAnyTlsPadding } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { A, U, harness } from "./harness.ts";

const h = await harness(3);
const base = A + "/server/manage";
const save = (
  name: string,
  type: string,
  protocol_settings: unknown,
  status = 200,
) =>
  h.api(
    base + "/save",
    1,
    {
      name,
      type,
      host: "node.example.test",
      port: 443,
      server_port: 443,
      group_ids: [1],
      protocol_settings,
    },
    status,
  );
const list = () => h.api<AdminNode[]>(base + "/getNodes?all=1", 1);
const nodeConfig = async (id: number, v2 = false) => {
  const response = await h.mf.dispatchFetch(
    "https://api.test" +
      (v2 ? "/api/v2/server/config" : "/api/v1/server/UniProxy/config") +
      "?token=" +
      h.nodeToken +
      "&node_id=" +
      id,
  );
  assert.equal(response.status, 200);
  return readJson<NodeConfiguration>(response);
};
try {
  await h.grant(2);
  const { token } = required(
    await h.one<UserCredential>("SELECT token FROM v2_user WHERE id=2"),
  );
  const subscribe = async (name: string, flag: string, status = 200) => {
    const response = await h.mf.dispatchFetch(
      "https://api.test/api/v1/client/subscribe?token=" +
        token +
        "&flag=" +
        flag +
        "&filter=" +
        encodeURIComponent(name),
    );
    assert.equal(
      response.status,
      status,
      name + "/" + flag + ": " + (await response.clone().text()),
    );
    return response;
  };
  const h2 = {
    node: { kernel_type: "singbox" },
    tls: {
      enabled: true,
      server_name: "inner.example.test",
      fingerprint: "ios",
      alpn: ["h2"],
    },
    transport: {
      kind: "h2",
      path: "/multiplex",
      hosts: ["a.example.test", "b.example.test"],
    },
  };
  for (const type of ["vmess", "vless", "trojan"]) {
    const name = "H2 " + type;
    await save(name, type, h2);
    const node = required((await list()).find((item) => item.name === name));
    const config = await nodeConfig(node.id);
    assert.deepEqual(config, await nodeConfig(node.id, true));
    assert.equal(config.kernel_type, "singbox");
    assert.equal(config.network, "h2");
    assert.deepEqual(config.networkSettings, {
      path: "/multiplex",
      host: h2.transport.hosts,
    });
    assert.deepEqual(config.tls_settings.alpn, ["h2"]);
    const sing = await readJson<SingDocument>(
      await subscribe(name, "sing_box"),
    );
    const outbound = sing.outbounds.find((item) => item.type === type);
    assert.deepEqual(required(outbound).transport, {
      type: "http",
      host: h2.transport.hosts,
      path: "/multiplex",
    });
    assert.equal(
      required(required(required(outbound).tls).utls).fingerprint,
      "ios",
    );
    if (type === "vmess") {
      const clash = await readJson<ClashDocument>(
        await subscribe(name, "clash"),
      );
      assert.deepEqual(required(clash.proxies[0])["h2-opts"], {
        host: h2.transport.hosts,
        path: "/multiplex",
      });
    } else await subscribe(name, "clash", 422);
    await subscribe(name, "base64", 422);
  }
  for (const patch of [
    { node: { kernel_type: "xray" } },
    { tls: { enabled: false } },
    { tls: { enabled: true, alpn: ["h2", "h2"] } },
    { transport: { kind: "h2", host: "ignored.example.test" } },
    { transport: { kind: "h2", hosts: ["a.test", "a.test"] } },
    { transport: { kind: "h2", path: "/x?ignored=true" } },
    { transport: { kind: "tcp", hosts: ["ignored.test"] } },
    { transport: { kind: "kcp" } },
  ])
    await save("Rejected H2", "vmess", { ...h2, ...patch }, 422);

  for (const type of ["hysteria2", "tuic", "naive", "http", "socks"])
    for (const fingerprint of ["chrome", "firefox"])
      await save(
        "Invalid fingerprint",
        type,
        { tls: { enabled: true, fingerprint } },
        422,
      );
  await save(
    "Plain VMess with fingerprint",
    "vmess",
    { tls: { enabled: false, fingerprint: "chrome" } },
    422,
  );

  const qqName = "QQ TLS fingerprint";
  await save(qqName, "vless", {
    tls: { enabled: true, server_name: "qq.example.test", fingerprint: "qq" },
  });
  const qqClash = await readJson<ClashDocument>(
    await subscribe(qqName, "clash"),
  );
  assert.equal(required(qqClash.proxies[0])["client-fingerprint"], "qq");
  const qqSing = await readJson<SingDocument>(
    await subscribe(qqName, "sing_box"),
  );
  assert.equal(
    required(
      required(
        required(qqSing.outbounds.find((item) => item.type === "vless")).tls,
      ).utls,
    ).fingerprint,
    "qq",
  );
  const qqUri = Buffer.from(
    await (await subscribe(qqName, "base64")).text(),
    "base64",
  )
    .toString()
    .trim();
  assert.equal(new URL(qqUri).searchParams.get("fp"), "qq");
  await subscribe(qqName, "surge", 422);

  await save("AES192", "shadowsocks", {
    cipher: "aes-192-gcm",
    node: { kernel_type: "singbox" },
  });
  await save(
    "Bad AES192",
    "shadowsocks",
    { cipher: "aes-192-gcm", node: { kernel_type: "xray" } },
    422,
  );
  for (const flag of ["clash", "sing_box", "shadowsocks", "base64"])
    assert.ok((await (await subscribe("AES192", flag)).text()).length > 0);

  await save("Client TUIC", "tuic", {
    tls: { enabled: true },
    tuic: { heartbeat: "17s", zero_rtt_handshake: true },
  });
  const tuicNode = required(
    (await list()).find((item) => item.name === "Client TUIC"),
  );
  const tuicConfig = await nodeConfig(tuicNode.id);
  assert.deepEqual(tuicConfig.tls_settings.alpn, ["h3"]);
  assert.deepEqual(tuicConfig, await nodeConfig(tuicNode.id, true));
  assert.equal(tuicConfig.auth_timeout, "3s");
  assert.equal(tuicConfig.heartbeat, "3s");
  assert.equal(tuicConfig.zero_rtt_handshake, false);
  assert.equal(tuicConfig.udp_relay_mode, undefined);
  const tuicClash = (
    await readJson<ClashDocument>(await subscribe("Client TUIC", "clash"))
  ).proxies[0];
  assert.equal(required(tuicClash)["heartbeat-interval"], 17000);
  assert.equal(required(tuicClash)["reduce-rtt"], true);
  const tuicSing = (
    await readJson<SingDocument>(await subscribe("Client TUIC", "sing_box"))
  ).outbounds.find((item) => item.type === "tuic");
  assert.equal(required(tuicSing).heartbeat, "17s");
  assert.equal(required(tuicSing).zero_rtt_handshake, true);
  await subscribe("Client TUIC", "base64", 422);

  await save("Client AnyTLS", "anytls", {
    tls: { enabled: true },
    anytls: {
      padding_scheme: upstreamAnyTlsPadding,
      idle_session_check_interval: "12s",
      idle_session_timeout: "45s",
      min_idle_session: 3,
    },
  });
  const anytlsNode = (await list()).find(
    (item) => item.name === "Client AnyTLS",
  );
  for (const v2 of [false, true])
    assert.deepEqual(
      (await nodeConfig(required(anytlsNode).id, v2)).padding_scheme,
      upstreamAnyTlsPadding,
    );
  const anyClash = (
    await readJson<ClashDocument>(await subscribe("Client AnyTLS", "clash"))
  ).proxies[0];
  assert.equal(required(anyClash)["idle-session-check-interval"], 12);
  assert.equal(required(anyClash)["idle-session-timeout"], 45);
  assert.equal(required(anyClash)["min-idle-session"], 3);
  const anySing = (
    await readJson<SingDocument>(await subscribe("Client AnyTLS", "sing_box"))
  ).outbounds.find((item) => item.type === "anytls");
  assert.equal(required(anySing).idle_session_check_interval, "12s");
  assert.equal(required(anySing).idle_session_timeout, "45s");
  assert.equal(required(anySing).min_idle_session, 3);
  await subscribe("Client AnyTLS", "base64", 422);

  for (const protocol_settings of [
    { tls: { unknown: true } },
    { tuic: { auth_timeout: "10s" } },
    { anytls: { idle_session_timout: "30s" } },
    { ss2022: { extra: 1 } },
    { hysteria2: { obfs: { type: "gecko" } } },
    { tuic: { heartbeat: "0s" } },
    { tuic: { heartbeat: "86401s" } },
    { tuic: { heartbeat: "1m" } },
    { anytls: { min_idle_session: 1025 } },
    { anytls: { idle_session_timeout: 30 } },
  ])
    await save("Unknown or invalid settings", "vmess", protocol_settings, 422);

  const ech = await h.api<GeneratedKeys>(base + "/generateKey", 1, {
    kind: "ech",
    public_name: "outer.example.test",
  });
  const echSettings = {
    tls: {
      enabled: true,
      server_name: "inner.example.test",
      ech: { enabled: true, config: ech.config },
    },
    ech_key_path: "/etc/xboard/ech.pem",
  };
  for (const settings of [
    echSettings,
    {
      tls: { enabled: true },
      hysteria2: { obfs: { enabled: true, password: "local-test-obfs" } },
    },
    { tls: { enabled: true, alpn: ["h2"] } },
  ])
    await save(
      "Unsupported managed Xray Hysteria2 inbound",
      "hysteria2",
      { ...settings, node: { kernel_type: "xray" } },
      422,
    );
  await save("Managed Xray Hysteria2", "hysteria2", {
    tls: { enabled: true, alpn: ["h3"] },
    node: { kernel_type: "xray" },
  });
  await save("ECH file", "vless", echSettings);
  const echNode = required(
    (await list()).find((item) => item.name === "ECH file"),
  );
  for (const v2 of [false, true]) {
    const value = (await nodeConfig(echNode.id, v2)).tls_settings.ech;
    assert.equal(required(value).key_path, echSettings.ech_key_path);
    assert.ok(!("key" in required(value)));
  }
  for (const flag of ["clash", "sing_box"])
    assert.ok(
      !(await (await subscribe("ECH file", flag)).text()).includes(
        echSettings.ech_key_path,
      ),
    );
  const model = await h.api<SubscriptionNode[]>(U + "/server/fetch", 2);
  assert.ok(!JSON.stringify(model).includes(echSettings.ech_key_path));
  assert.ok(!JSON.stringify(model).includes("padding_scheme"));
  for (const ech_key_path of [
    "relative.pem",
    "/etc/../secret",
    "/etc/./secret",
    "/tmp/",
    "/tmp/bad\nkey",
  ])
    await save("Bad ECH path", "vless", { ...echSettings, ech_key_path }, 422);
  await save(
    "Two ECH sources",
    "vless",
    { ...echSettings, ech_private_key: ech.key },
    422,
  );
  await save(
    "Disabled ECH path",
    "vless",
    { tls: { enabled: true }, ech_key_path: "/etc/ech.pem" },
    422,
  );
  console.log(
    "✓ Protocol fields: H2/iOS/AES192, native TUIC/AnyTLS options, strict fields, ECH node-only paths and V1/V2/public projections",
  );
} finally {
  await h.mf.dispose();
}
