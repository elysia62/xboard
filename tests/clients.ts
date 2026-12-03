import type { ProtocolFixture } from "./protocol-fixtures.ts";
import { required } from "./test-types.ts";
import assert from "node:assert/strict";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  generate_subscription,
  initSync,
  ss2022_user_key,
} from "../packages/wasm/generated/xboard_wasm.js";
const sing = process.env.SING_BOX_BIN,
  mihomo = process.env.MIHOMO_BIN;
assert.ok(
  sing && mihomo,
  "Set SING_BOX_BIN and MIHOMO_BIN to installed official client binaries.",
);
initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const temporary = await mkdtemp(join(tmpdir(), "xboard-clients-"));
try {
  const protocols = [
    "vmess",
    "vless",
    "trojan",
    "shadowsocks",
    "hysteria2",
    "tuic",
  ];
  const base: ProtocolFixture[] = protocols.map((protocol, i) => ({
    id: i + 1,
    name: "Fixture " + protocol,
    protocol,
    host: "127.0.0.1",
    port: 30001 + i,
    tags: [],
    tls: {
      enabled: protocol !== "shadowsocks",
      server_name: "example.test",
      fingerprint: ["vless", "trojan", "vmess"].includes(protocol)
        ? "chrome"
        : "",
    },
    transport: { kind: "tcp" },
    cipher: "aes-128-gcm",
    flow: "",
  }));
  base.push({
    ...required(base[1]),
    id: 7,
    name: "Reality fixture",
    tls: {
      enabled: true,
      server_name: "example.test",
      fingerprint: "chrome",
      reality_public_key: "wIPr5GQ0bZBflZTrDk2FKqNnB0yRfI8u7MQFc7fa3UQ",
      reality_short_id: "0123456789abcdef",
    },
    flow: "xtls-rprx-vision",
  });
  base.push({
    ...required(base[0]),
    id: 8,
    name: "Websocket fixture",
    transport: { kind: "ws", path: "/ws?token=value", host: "example.test" },
  });
  base.push({
    ...required(base[1]),
    id: 9,
    name: "gRPC fixture",
    transport: { kind: "grpc", service_name: "proxy" },
  });
  for (const [bits, length] of [
    [128, 16],
    [256, 32],
  ] as const)
    base.push({
      ...required(base[3]),
      id: 10 + required(length),
      name: `SS2022 AES-${bits}`,
      cipher: `2022-blake3-aes-${bits}-gcm`,
      ss2022: { server_key: randomBytes(length).toString("base64") },
    });
  base.push({
    ...required(base[4]),
    id: 50,
    name: "Hysteria 2 Salamander",
    hysteria2: {
      obfs: { enabled: true, password: "local+obfs/fixture&secret" },
      up_mbps: 20,
      down_mbps: 80,
    },
  });
  base.push({
    ...required(base[4]),
    id: 51,
    name: "Hysteria 2 port hopping",
    hysteria2: {
      obfs: { enabled: true, password: "hopping-fixture" },
      up_mbps: 20,
      down_mbps: 80,
      ports: "443,20000-21000",
      hop_interval: 15,
    },
  });
  for (const [i, congestion] of ["bbr", "cubic", "new_reno"].entries())
    for (const [j, relay] of ["native", "quic"].entries())
      base.push({
        ...required(base[5]),
        id: 60 + i * 2 + j,
        name: `TUIC ${congestion} ${relay}`,
        tuic: { congestion_control: congestion, udp_relay_mode: relay },
      });
  base.push({
    ...required(base[0]),
    id: 70,
    name: "AnyTLS standard",
    protocol: "anytls",
    tls: { enabled: true, server_name: "example.test" },
  });
  base.push({
    ...required(base[0]),
    id: 71,
    name: "Naive native",
    protocol: "naive",
    tls: { enabled: true, server_name: "example.test" },
  });
  base.push({
    ...required(base[0]),
    id: 72,
    name: "AnyTLS custom TLS",
    protocol: "anytls",
    tls: {
      enabled: true,
      server_name: "example.test",
      alpn: ["h2", "http/1.1"],
      fingerprint: "chrome",
    },
  });
  for (const [i, source] of base.slice(0, 3).entries()) {
    base.push({
      ...source,
      id: 80 + i,
      name: `HTTPUpgrade ${source.protocol}`,
      transport: {
        kind: "httpupgrade",
        path: "/upgrade",
        host: "cdn.example.test",
      },
    });
    base.push({
      ...source,
      id: 90 + i,
      name: `WebSocket early data ${source.protocol}`,
      transport: {
        kind: "ws",
        path: "/ws-early",
        host: "cdn.example.test",
        max_early_data: 2048,
        early_data_header_name: "Sec-WebSocket-Protocol",
      },
    });
  }
  for (const [i, mode] of [
    "auto",
    "packet-up",
    "stream-up",
    "stream-one",
  ].entries())
    base.push({
      ...required(base[1]),
      id: 100 + i,
      name: `VLESS XHTTP ${mode}`,
      transport: {
        kind: "xhttp",
        path: "/xhttp/",
        host: "cdn.example.test",
        mode,
      },
    });
  for (const [i, protocol] of ["socks", "http"].entries()) {
    for (const enabled of [false, true]) {
      base.push({
        ...required(base[0]),
        id: 120 + i * 2 + Number(enabled),
        name: `${protocol.toUpperCase()} ${enabled ? "TLS" : "plain"}`,
        protocol,
        host: "proxy.example.test",
        tls: { enabled, server_name: enabled ? "proxy.example.test" : "" },
      });
    }
  }
  for (const [i, source] of base.slice(0, 3).entries()) {
    for (const [j, protocol] of ["smux", "yamux", "h2mux"].entries())
      base.push({
        ...source,
        id: 200 + i * 3 + j,
        name: `Multiplex ${source.protocol} ${protocol}`,
        multiplex: {
          enabled: true,
          protocol,
          max_connections: 4,
          min_streams: 8,
          padding: true,
        },
      });
    base.push({
      ...source,
      id: 220 + i,
      name: `TCP Brutal ${source.protocol}`,
      multiplex: {
        enabled: true,
        protocol: "yamux",
        padding: true,
        brutal: { enabled: true, up_mbps: 20, down_mbps: 80 },
      },
    });
  }
  for (const format of ["sing_box", "clash"]) {
    const rendered = JSON.parse(
      generate_subscription(
        JSON.stringify({
          format,
          credential: "550e8400-e29b-41d4-a716-446655440000",
          user_id: 73,
          nodes: base,
        }),
      ),
    );
    const selected = base.filter((n) =>
      format === "clash"
        ? n.protocol !== "naive"
        : !(n.protocol === "socks" && required(n.tls).enabled) &&
          required(n.transport).kind !== "xhttp" &&
          !(
            required(n.transport).kind === "ws" &&
            required(required(n.transport).path).includes("?")
          ),
    );
    assert.equal(rendered.count, selected.length);
    assert.equal(rendered.warnings.length, base.length - selected.length);
    const content = rendered.content;
    const parsed = JSON.parse(content),
      entries = format === "clash" ? parsed.proxies : parsed.outbounds.slice(2);
    for (const [i, node] of selected.entries()) {
      if (node.multiplex) {
        const expected: Record<string, unknown> = {
          enabled: true,
          protocol: node.multiplex.protocol,
          padding: true,
        };
        if (node.multiplex.brutal)
          expected[format === "clash" ? "brutal-opts" : "brutal"] =
            format === "clash"
              ? { enabled: true, up: 20, down: 80 }
              : { enabled: true, up_mbps: 20, down_mbps: 80 };
        else {
          expected[format === "clash" ? "max-connections" : "max_connections"] =
            4;
          expected[format === "clash" ? "min-streams" : "min_streams"] = 8;
        }
        assert.deepEqual(
          entries[i][format === "clash" ? "smux" : "multiplex"],
          expected,
        );
      }
      if (node.ss2022)
        assert.equal(
          entries[i].password,
          node.ss2022.server_key +
            ":" +
            ss2022_user_key(
              required(node.cipher),
              "550e8400-e29b-41d4-a716-446655440000",
            ),
        );
      if (node.tuic)
        assert.equal(
          entries[i][format === "clash" ? "udp-relay-mode" : "udp_relay_mode"],
          node.tuic.udp_relay_mode,
        );
      if (node.hysteria2)
        assert.equal(entries[i][format === "clash" ? "down" : "down_mbps"], 80);
      if (node.hysteria2?.ports) {
        if (format === "clash") {
          assert.equal(entries[i].ports, "443,20000-21000");
          assert.equal(entries[i]["hop-interval"], 15);
        } else {
          assert.deepEqual(entries[i].server_ports, ["443:443", "20000:21000"]);
          assert.equal(entries[i].hop_interval, "15s");
          assert.equal(entries[i].server_port, undefined);
        }
      }
      if (required(node.transport).kind === "httpupgrade") {
        assert.equal(
          format === "clash"
            ? entries[i]["ws-opts"]["v2ray-http-upgrade"]
            : entries[i].transport.type,
          format === "clash" ? true : "httpupgrade",
        );
        assert.equal(
          format === "clash"
            ? entries[i]["ws-opts"].path
            : entries[i].transport.path,
          required(node.transport).path,
        );
      }
      if (required(node.transport).max_early_data)
        assert.equal(
          format === "clash"
            ? entries[i]["ws-opts"]["max-early-data"]
            : entries[i].transport.max_early_data,
          2048,
        );
      if (required(node.transport).kind === "xhttp") {
        assert.equal(entries[i].network, "xhttp");
        assert.equal(
          entries[i]["xhttp-opts"].mode,
          required(node.transport).mode,
        );
      }
    }
    const path = join(temporary, format + ".json");
    await writeFile(path, content);
    const result: ReturnType<typeof spawnSync> = spawnSync(
      format === "sing_box" ? sing : mihomo,
      format === "sing_box"
        ? ["check", "-c", path]
        : ["-t", "-d", temporary, "-f", path],
      { encoding: "utf8", timeout: 20000 },
    );
    assert.equal(result.status, 0, result.stdout + "\n" + result.stderr);
    console.log(
      "✓ " +
        format +
        " imports supported protocols, HTTPUpgrade, WebSocket early data, capability-filtered XHTTP and 12 multiplex/Brutal fixtures",
    );
  }
  const extensions = base.filter(
    (n) => n.ss2022 || (n.hysteria2 && !n.hysteria2.ports) || n.tuic,
  );
  const uriResult = JSON.parse(
    generate_subscription(
      JSON.stringify({
        format: "base64",
        credential: "550e8400-e29b-41d4-a716-446655440000",
        nodes: extensions,
      }),
    ),
  );
  const links = Buffer.from(uriResult.content, "base64")
    .toString("utf8")
    .split("\n");
  for (const [i, node] of extensions.entries()) {
    const url = new URL(links[i]);
    if (node.ss2022) {
      assert.equal(decodeURIComponent(url.username), node.cipher);
      assert.equal(
        decodeURIComponent(url.password),
        node.ss2022.server_key +
          ":" +
          ss2022_user_key(
            required(node.cipher),
            "550e8400-e29b-41d4-a716-446655440000",
          ),
      );
    }
    if (node.hysteria2) {
      assert.equal(
        url.searchParams.get("obfs-password"),
        required(node.hysteria2.obfs).password,
      );
      assert.equal(url.searchParams.get("upmbps"), null);
      assert.equal(url.searchParams.get("downmbps"), null);
    }
    if (node.tuic)
      assert.equal(
        url.searchParams.get("udp_relay_mode"),
        node.tuic.udp_relay_mode,
      );
  }
  for (const format of ["surge", "quantumult_x"]) {
    const result = JSON.parse(
      generate_subscription(
        JSON.stringify({
          format,
          credential: "550e8400-e29b-41d4-a716-446655440000",
          nodes: base.filter((n) => n.ss2022),
        }),
      ),
    );
    assert.equal(result.count, 0);
    assert.equal(result.warnings.length, 2);
    assert.equal(result.content, "");
  }
  console.log(
    "✓ SIP002 userinfo, Hysteria URI excludes bandwidth, TUIC URI options and explicit Surge/Quantumult X SS2022 exclusion",
  );
  const transports = base.filter(
    (n) =>
      ["httpupgrade", "xhttp"].includes(required(required(n.transport).kind)) ||
      required(n.transport).max_early_data,
  );
  const transportUris = JSON.parse(
    generate_subscription(
      JSON.stringify({
        format: "base64",
        credential: "550e8400-e29b-41d4-a716-446655440000",
        nodes: transports,
      }),
    ),
  );
  assert.equal(transportUris.count, transports.length);
  const transportLinks = Buffer.from(transportUris.content, "base64")
    .toString()
    .split("\n");
  for (const [i, node] of transports.entries()) {
    const path =
      required(node.transport).path +
      (required(node.transport).max_early_data
        ? required(required(node.transport).path).includes("?")
          ? "&ed=2048"
          : "?ed=2048"
        : "");
    if (node.protocol === "vmess") {
      const uri = JSON.parse(
        Buffer.from(transportLinks[i].slice(8), "base64").toString(),
      );
      assert.equal(uri.net, required(node.transport).kind);
      assert.equal(uri.path, path);
      if (required(node.transport).kind === "httpupgrade")
        assert.equal(uri.type, "httpupgrade");
    } else {
      const uri = new URL(transportLinks[i]);
      assert.equal(uri.searchParams.get("type"), required(node.transport).kind);
      assert.equal(uri.searchParams.get("path"), path);
      assert.equal(uri.searchParams.get("host"), required(node.transport).host);
      if (required(node.transport).kind === "xhttp")
        assert.equal(
          uri.searchParams.get("mode"),
          required(node.transport).mode,
        );
    }
  }
  for (const format of [
    "surge",
    "quantumult_x",
    "stash",
    "loon",
    "surfboard",
    "shadowrocket",
  ]) {
    const out = JSON.parse(
      generate_subscription(
        JSON.stringify({
          format,
          credential: "550e8400-e29b-41d4-a716-446655440000",
          nodes: transports,
        }),
      ),
    );
    assert.equal(out.count, 0);
    assert.equal(out.warnings.length, transports.length);
  }
  console.log(
    "✓ Portable transport URI parameters and explicit unsupported-format exclusions",
  );
  console.log(
    "Client configuration validation passed; no proxy connection was made.",
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
