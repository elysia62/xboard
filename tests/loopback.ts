import type { NativeListener } from "./protocol-fixtures.ts";
import type { FixtureSocket } from "./protocol-fixtures.ts";
import { required } from "./test-types.ts";
import type { ProxyStatus, WireCase } from "./protocol-fixtures.ts";
import { localHysteriaPorts } from "./hysteria2-loopback.ts";
import { waitForSocksListener } from "./native-client-helpers.ts";
import { upstreamAnyTlsPadding } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, createConnection } from "node:net";
import { createSocket } from "node:dgram";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import {
  initSync,
  generate_subscription,
  ss2022_user_key,
} from "../packages/wasm/generated/xboard_wasm.js";

const sing = process.env.SING_BOX_BIN,
  mihomo = process.env.MIHOMO_BIN;
assert.ok(
  sing && mihomo,
  "Set SING_BOX_BIN and MIHOMO_BIN to installed official binaries.",
);
initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const temporary = await mkdtemp(join(tmpdir(), "xboard-loopback-"));
const children = new Set<import("node:child_process").ChildProcess>(),
  sockets = new Set<FixtureSocket>();
let tcpEcho: import("node:net").Server | undefined;
let udpEcho: import("node:dgram").Socket | undefined;
function tracked<T extends FixtureSocket>(socket: T) {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  return socket;
}
async function freePort(udp = false) {
  if (udp) {
    const socket = createSocket("udp4");
    socket.bind(0, "127.0.0.1");
    await once(socket, "listening");
    const port = (socket.address() as import("node:net").AddressInfo).port;
    await new Promise<void>((resolve) => socket.close(() => resolve()));
    return port;
  }
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as import("node:net").AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
async function stop(process: import("node:child_process").ChildProcess) {
  if (process.exitCode === null && process.signalCode === null) {
    process.kill("SIGTERM");
    await Promise.race([once(process, "exit"), delay(1500)]);
    if (process.exitCode === null && process.signalCode === null) {
      process.kill("SIGKILL");
      await once(process, "exit");
    }
  }
  children.delete(process);
}
async function start(binary: string, args: string[], ready: RegExp) {
  const process = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
  children.add(process);
  let log = "";
  const trackedProcess = Object.assign(process, { fixtureLog: () => log });
  for (const stream of [process.stdout, process.stderr])
    stream.on("data", (v) => {
      log = (log + v).slice(-12000);
    });
  for (let i = 0; i < 200; i++) {
    if (process.exitCode !== null)
      throw new Error(`Local proxy exited: ${log}`);
    if (ready.test(log)) return trackedProcess;
    await delay(25);
  }
  throw new Error(`Local proxy did not become ready: ${log}`);
}
function reader(socket: import("node:net").Socket) {
  let buffered = Buffer.alloc(0),
    failure: Error | undefined,
    wake: (() => void) | undefined;
  socket.on("data", (data) => {
    buffered = Buffer.concat([buffered, data]);
    wake?.();
  });
  socket.on("error", (error) => {
    failure = error;
    wake?.();
  });
  socket.on("end", () => {
    failure = new Error("Unexpected TCP end");
    wake?.();
  });
  return async function read(length: number) {
    const deadline = Date.now() + 8000;
    while (buffered.length < length) {
      if (failure) throw failure;
      if (Date.now() >= deadline)
        throw new Error("Local SOCKS/echo read timeout");
      await Promise.race([
        new Promise<void>((resolve) => {
          wake = resolve;
        }),
        delay(100),
      ]);
    }
    const result = buffered.subarray(0, length);
    buffered = buffered.subarray(length);
    return result;
  };
}
function ipv4Port(port: number) {
  const header = Buffer.from([1, 127, 0, 0, 1, 0, 0]);
  header.writeUInt16BE(port, 5);
  return header;
}
async function socks(port: number, command: number, destination: number) {
  const socket = tracked(createConnection({ host: "127.0.0.1", port }));
  const read = reader(socket);
  await once(socket, "connect");
  socket.write(Buffer.from([5, 1, 0]));
  assert.deepEqual(
    await read(2).catch((e) => {
      throw new Error("SOCKS greeting: " + String(e));
    }),
    Buffer.from([5, 0]),
  );
  socket.write(
    Buffer.concat([Buffer.from([5, command, 0]), ipv4Port(destination)]),
  );
  const header = await read(4).catch((e) => {
    throw new Error("SOCKS command " + command + ": " + String(e));
  });
  assert.equal(header[0], 5);
  assert.equal(header[1], 0, "SOCKS connect/UDP associate failed");
  let address;
  if (header[3] === 1) address = await read(4);
  else if (header[3] === 4) address = await read(16);
  else if (header[3] === 3) address = await read((await read(1))[0]!);
  else throw new Error("Invalid SOCKS address");
  void address;
  return { socket, read, port: (await read(2)).readUInt16BE(0) };
}
async function transfer(
  clientPort: number,
  tcpPort: number,
  udpPort: number,
  name: string,
  tcpOnly = false,
) {
  const connection = await socks(clientPort, 1, tcpPort);
  try {
    const payload = Buffer.concat([
      Buffer.from("xboard-tcp:" + name + ":"),
      randomBytes(32768),
    ]);
    connection.socket.write(payload);
    assert.deepEqual(await connection.read(payload.length), payload);
  } finally {
    connection.socket.destroy();
  }
  if (tcpOnly) return;
  const udp = tracked(createSocket("udp4"));
  udp.bind(0, "127.0.0.1");
  await once(udp, "listening");
  let association;
  try {
    association = await socks(
      clientPort,
      3,
      (udp.address() as import("node:net").AddressInfo).port,
    );
    const payload = Buffer.concat([
      Buffer.from("xboard-udp:" + name + ":"),
      randomBytes(256),
    ]);
    const packet = Buffer.concat([
      Buffer.from([0, 0, 0]),
      ipv4Port(udpPort),
      payload,
    ]);
    const received = Promise.race([
      once(udp, "message"),
      delay(8000, undefined, { ref: false }).then(() => {
        throw new Error("Local UDP echo timeout: " + name);
      }),
    ]);
    udp.send(packet, association.port, "127.0.0.1");
    const [reply, peer] = await received;
    assert.equal(peer.address, "127.0.0.1");
    assert.equal(reply[2], 0);
    assert.equal(reply[3], 1);
    assert.equal(reply.readUInt16BE(8), udpPort);
    assert.deepEqual(reply.subarray(10), payload);
  } finally {
    association?.socket.destroy();
    udp.close();
  }
}

try {
  const key = join(temporary, "key.pem"),
    certificate = join(temporary, "cert.pem");
  const cert = spawnSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-sha256",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      certificate,
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(
    cert.status,
    0,
    "A local ephemeral TLS certificate is required: " + cert.stderr,
  );
  tcpEcho = createServer((socket) => {
    tracked(socket);
    socket.on("data", (data) => socket.write(data));
  });
  tcpEcho.listen(0, "127.0.0.1");
  await once(tcpEcho, "listening");
  udpEcho = createSocket("udp4");
  udpEcho.on("message", (data, sender) => {
    assert.equal(sender.address, "127.0.0.1");
    required(udpEcho).send(data, sender.port, "127.0.0.1");
  });
  udpEcho.bind(0, "127.0.0.1");
  await once(udpEcho, "listening");
  const originalCases: WireCase[] = [
    { name: "AnyTLS standard", protocol: "anytls", padding: [] },
    {
      name: "AnyTLS custom padding",
      protocol: "anytls",
      padding: upstreamAnyTlsPadding,
    },
    { name: "Naive HTTP2 native", protocol: "naive" },
    {
      name: "SOCKS5 authenticated",
      protocol: "socks",
      tls: { enabled: false },
    },
    {
      name: "HTTP CONNECT authenticated",
      protocol: "http",
      tls: { enabled: false },
    },
    {
      name: "SS2022 AES-128",
      protocol: "shadowsocks",
      cipher: "2022-blake3-aes-128-gcm",
      ss2022: { server_key: randomBytes(16).toString("base64") },
    },
    {
      name: "SS2022 AES-256",
      protocol: "shadowsocks",
      cipher: "2022-blake3-aes-256-gcm",
      ss2022: { server_key: randomBytes(32).toString("base64") },
    },
    {
      name: "Hysteria 2 Salamander and port hopping",
      protocol: "hysteria2",
      hysteria2: {
        obfs: { enabled: true, password: randomBytes(24).toString("base64") },
        up_mbps: 20,
        down_mbps: 80,
      },
    },
    ...["bbr", "cubic", "new_reno"].flatMap((congestion_control) =>
      ["native", "quic"].map((udp_relay_mode) => ({
        name: `TUIC ${congestion_control} ${udp_relay_mode}`,
        protocol: "tuic",
        tuic: { congestion_control, udp_relay_mode },
      })),
    ),
  ];
  const transportCases: WireCase[] = [
    ...["vmess", "vless", "trojan"].flatMap((protocol) => [
      {
        name: `HTTPUpgrade ${protocol}`,
        protocol,
        transport: { kind: "httpupgrade", path: "/upgrade", host: "localhost" },
      },
      {
        name: `WebSocket early data ${protocol}`,
        protocol,
        transport: {
          kind: "ws",
          path: "/websocket",
          host: "localhost",
          max_early_data: 2048,
          early_data_header_name: "Sec-WebSocket-Protocol",
        },
      },
    ]),
    ...[true, false].flatMap((tls) =>
      ["auto", "packet-up", "stream-up", "stream-one"].map((mode) => ({
        name: `VLESS XHTTP ${mode}${tls ? "" : " plaintext"}`,
        protocol: "vless",
        ...(tls ? {} : { tls: { enabled: false } }),
        transport: { kind: "xhttp", path: "/xhttp/", host: "localhost", mode },
      })),
    ),
  ];
  const cases = process.argv.includes("--xhttp-plaintext-only")
    ? transportCases.filter((test) => test.tls?.enabled === false)
    : process.argv.includes("--transports-only")
      ? transportCases
      : [...originalCases, ...transportCases];
  let completed = 0;
  for (const [index, test] of cases.entries()) {
    const credential = randomUUID(),
      serverPort = await freePort(
        ["hysteria2", "tuic"].includes(test.protocol),
      );
    const { padding, ...publicTest } = test;
    const node = {
      id: index + 1,
      host: "127.0.0.1",
      port: serverPort,
      tls: {
        enabled: test.protocol !== "shadowsocks",
        server_name: "localhost",
        insecure: test.protocol !== "naive",
        alpn: ["hysteria2", "tuic"].includes(test.protocol) ? ["h3"] : [],
      },
      transport: { kind: "tcp" },
      ...publicTest,
    };
    const inbound: NativeListener = {
      type: test.protocol,
      listen: "127.0.0.1",
      listen_port: serverPort,
    };
    if (test.protocol === "shadowsocks")
      Object.assign(inbound, {
        method: test.cipher,
        password: required(test.ss2022).server_key,
        users: [
          {
            name: "fixture",
            password: ss2022_user_key(required(test.cipher), credential),
          },
        ],
      });
    else if (["socks", "http"].includes(test.protocol))
      inbound.users = [{ username: credential, password: credential }];
    else {
      inbound.tls = {
        enabled: true,
        server_name: "localhost",
        certificate_path: certificate,
        key_path: key,
        alpn: ["hysteria2", "tuic"].includes(test.protocol)
          ? ["h3"]
          : test.protocol === "naive"
            ? ["h2"]
            : [],
      };
      if (test.protocol === "hysteria2")
        Object.assign(inbound, {
          users: [{ name: "fixture", password: credential }],
          obfs: {
            type: "salamander",
            password: required(required(test.hysteria2).obfs).password,
          },
          up_mbps: 80,
          down_mbps: 20,
        });
      else if (test.protocol === "anytls")
        Object.assign(inbound, {
          users: [{ name: "fixture", password: credential }],
          padding_scheme: padding,
        });
      else if (test.protocol === "naive")
        Object.assign(inbound, {
          network: "tcp",
          users: [{ username: "73", password: credential }],
        });
      else if (["vmess", "vless", "trojan"].includes(test.protocol)) {
        inbound.users = [
          test.protocol === "trojan"
            ? { name: "fixture", password: credential }
            : { name: "fixture", uuid: credential },
        ];
        const transport = required(test.transport);
        if (transport.kind !== "xhttp") {
          inbound.transport = {
            type: required(transport.kind),
            path: required(transport.path),
          };
          if (transport.kind === "httpupgrade")
            required(inbound.transport).host = required(transport.host);
          if (transport.max_early_data) {
            required(inbound.transport).max_early_data =
              transport.max_early_data;
            required(inbound.transport).early_data_header_name = required(
              transport.early_data_header_name,
            );
          }
        }
      } else
        Object.assign(inbound, {
          users: [{ name: "fixture", uuid: credential, password: credential }],
          congestion_control: required(test.tuic).congestion_control,
        });
    }
    const isXhttp = test.transport?.kind === "xhttp";
    const serverConfig = isXhttp
      ? {
          "mixed-port": 0,
          "allow-lan": false,
          "bind-address": "127.0.0.1",
          "log-level": "debug",
          "find-process-mode": "off",
          dns: { enable: false },
          listeners: [
            {
              name: "local-xhttp",
              type: "vless",
              listen: "127.0.0.1",
              port: serverPort,
              users: [{ username: "fixture", uuid: credential }],
              "allow-insecure": !required(node.tls).enabled,
              // Inline ephemeral PEM keeps Mihomo's safe-path restriction enabled.
              ...(required(node.tls).enabled
                ? {
                    certificate: await readFile(certificate, "utf8"),
                    "private-key": await readFile(key, "utf8"),
                  }
                : {}),
              "xhttp-config": {
                host: required(test.transport).host,
                path: required(test.transport).path,
                mode: required(test.transport).mode,
              },
            },
          ],
          rules: ["IP-CIDR,127.0.0.0/8,DIRECT,no-resolve", "MATCH,REJECT"],
        }
      : {
          log: { level: "info" },
          inbounds: [inbound],
          outbounds: [{ type: "direct", tag: "local-only" }],
          route: {
            rules: [
              {
                ip_cidr: ["127.0.0.0/8"],
                action: "route",
                outbound: "local-only",
              },
              { action: "reject" },
            ],
            final: "local-only",
          },
        };
    const serverFile = join(temporary, `server-${index}.json`);
    await writeFile(serverFile, JSON.stringify(serverConfig), { mode: 0o600 });
    const serverWork = join(temporary, `server-work-${index}`);
    await mkdir(serverWork, { mode: 0o700 });
    const server = await start(
      isXhttp ? mihomo : sing,
      isXhttp
        ? ["-d", serverWork, "-f", serverFile]
        : ["run", "-c", serverFile],
      isXhttp ? /Vless\[local-xhttp\] proxy listening at/ : /sing-box started/,
    );
    const hopping =
      test.protocol === "hysteria2"
        ? await localHysteriaPorts(serverPort)
        : undefined;
    if (hopping)
      node.hysteria2 = {
        ...node.hysteria2,
        ports: hopping.ports,
        hop_interval: 5,
      };
    try {
      for (const format of isXhttp
        ? ["clash"]
        : test.protocol === "naive"
          ? ["sing_box"]
          : ["sing_box", "clash"]) {
        hopping?.reset();
        const clientPort = await freePort();
        const controllerPort = format === "clash" ? await freePort() : null;
        const controllerSecret = randomBytes(24).toString("hex");
        const rendered = JSON.parse(
          generate_subscription(
            JSON.stringify({ format, credential, user_id: 73, nodes: [node] }),
          ),
        );
        assert.equal(rendered.count, 1);
        const config = JSON.parse(rendered.content);
        if (format === "sing_box") {
          config.inbounds[0].listen_port = clientPort;
          config.log.level = "info";
          if (test.protocol === "naive")
            config.outbounds[2].tls.certificate_path = certificate;
        } else {
          config["mixed-port"] = clientPort;
          config["allow-lan"] = false;
          config["bind-address"] = "127.0.0.1";
          config["log-level"] = "debug";
          config["find-process-mode"] = "off";
          config["external-controller"] = `127.0.0.1:${controllerPort}`;
          config.secret = controllerSecret;
          config.dns = { enable: false };
        }
        const file = join(temporary, `client-${index}-${format}.json`);
        await writeFile(file, JSON.stringify(config), { mode: 0o600 });
        const work = join(temporary, `mihomo-${index}-${format}`);
        await mkdir(work, { mode: 0o700 });
        const client = await start(
          format === "sing_box" ? sing : mihomo,
          format === "sing_box"
            ? ["run", "-c", file]
            : ["-d", work, "-f", file],
          format === "sing_box"
            ? /sing-box started/
            : /Start initial compatible provider PROXY/,
        );
        try {
          if (format === "clash") {
            // Listener readiness precedes provider readiness; require the selected generated node.
            let ready = false;
            for (let attempt = 0; attempt < 100; attempt++) {
              const response = await fetch(
                `http://127.0.0.1:${controllerPort}/proxies/PROXY`,
                {
                  headers: { authorization: "Bearer " + controllerSecret },
                  signal: AbortSignal.timeout(1000),
                },
              );
              const state = (await response.json()) as ProxyStatus;
              if (
                response.ok &&
                state.now === config.proxies[0].name &&
                state.all?.includes(state.now)
              ) {
                ready = true;
                break;
              }
              await delay(25);
            }
            assert.ok(
              ready,
              "Mihomo must select the generated proxy before transfer",
            );
          }
          await waitForSocksListener(clientPort);
          const send = () =>
            transfer(
              clientPort,
              (required(tcpEcho).address() as import("node:net").AddressInfo)
                .port,
              (required(udpEcho).address() as import("node:net").AddressInfo)
                .port,
              test.name,
              ["naive", "http"].includes(test.protocol),
            );
          await send();
          if (hopping) await hopping.checkHop(send);
          completed++;
          console.log(
            `✓ ${format}: ${test.name} actual TCP${test.protocol === "naive" ? " (native HTTP2)" : test.protocol === "http" ? " (HTTP CONNECT)" : " + UDP"} loopback`,
          );
        } catch (error) {
          throw new Error(
            `${format} ${test.name}: ${String(error)}\nClient exit=${client.exitCode} signal=${client.signalCode}: ${client.fixtureLog()}\nServer exit=${server.exitCode} signal=${server.signalCode}: ${server.fixtureLog()}`,
            { cause: error },
          );
        } finally {
          await stop(client);
        }
      }
    } finally {
      await stop(server);
      if (hopping) await hopping.close();
    }
  }
  console.log(
    `${completed} loopback protocol checks passed. Every listener and destination was 127.0.0.1; only ephemeral local credentials/certificates were used.`,
  );
} finally {
  for (const socket of sockets) {
    if ("destroy" in socket) socket.destroy();
    else
      try {
        socket.close();
      } catch {}
  }
  for (const child of children) await stop(child);
  if (tcpEcho) await new Promise((resolve) => required(tcpEcho).close(resolve));
  if (udpEcho)
    await new Promise<void>((resolve) =>
      required(udpEcho).close(() => resolve()),
    );
  await rm(temporary, { recursive: true, force: true });
}
