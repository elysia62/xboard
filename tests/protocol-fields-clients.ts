import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import {
  createConnection,
  createServer,
  type AddressInfo,
  type Socket,
} from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  generate_subscription,
  initSync,
} from "../packages/wasm/generated/xboard_wasm.js";
import { waitForSocksListener } from "./native-client-helpers.ts";

import type {
  ClientDocument,
  ClientProxy,
  NativeListener,
  ProtocolFixture,
} from "./protocol-fixtures.ts";
import { required } from "./test-types.ts";
type Format = "sing_box" | "clash";
type Fixture = Pick<
  ProtocolFixture,
  "name" | "protocol" | "transport" | "tls" | "cipher" | "anytls" | "tuic"
>;
const sing = process.env.SING_BOX_BIN;
const mihomo = process.env.MIHOMO_BIN;
assert.ok(
  sing && mihomo,
  "Set SING_BOX_BIN and MIHOMO_BIN to official client binaries.",
);
initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const temporary = await mkdtemp(join(tmpdir(), "xboard-protocol-fields-"));
const artifacts = join(
  process.cwd(),
  "build/verification-logs/protocol-fields",
);
await mkdir(artifacts, { recursive: true });
const children = new Set<ChildProcess>();
const sockets = new Set<Socket>();
const results: {
  name: string;
  format: Format;
  parsed: boolean;
  tcp: boolean;
  udp: boolean;
}[] = [];
function run(binary: string, args: string[]) {
  const output = spawnSync(binary, args, { encoding: "utf8", timeout: 20_000 });
  assert.equal(
    output.status,
    0,
    `${binary} ${args[0]} failed: ${output.stdout}\n${output.stderr}`,
  );
  return output.stdout.trim();
}
function track(socket: Socket) {
  sockets.add(socket);
  socket.on("error", () => {});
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
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
async function stop(child: ChildProcess) {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    await Promise.race([once(child, "exit"), delay(1500)]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await once(child, "exit");
    }
  }
  children.delete(child);
}
async function start(
  binary: string,
  args: string[],
  ready: RegExp,
  name: string,
) {
  const child = spawn(binary, args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, SSL_CERT_FILE: join(temporary, "cert.pem") },
  });
  children.add(child);
  let log = "";
  let failure: Error | undefined;
  child.on("error", (error) => {
    failure = error;
  });
  for (const stream of [child.stdout!, child.stderr!])
    stream.on("data", (data) => {
      log = (log + data).slice(-24000);
    });
  for (let i = 0; i < 200; i++) {
    if (failure) throw failure;
    if (child.exitCode !== null) throw new Error(`${name} exited: ${log}`);
    if (ready.test(log)) return { child, log: () => log };
    await delay(25);
  }
  throw new Error(`${name} did not start: ${log}`);
}
function reader(socket: Socket) {
  let buffer = Buffer.alloc(0);
  let failure: Error | undefined;
  socket.on("data", (data) => {
    buffer = Buffer.concat([buffer, data]);
  });
  socket.on("error", (error) => {
    failure = error;
  });
  socket.on("end", () => {
    failure = new Error("Unexpected connection end");
  });
  return async (count: number) => {
    const deadline = Date.now() + 8000;
    while (buffer.length < count) {
      if (failure) throw failure;
      assert.ok(Date.now() < deadline, "SOCKS/echo timeout");
      await delay(10);
    }
    const value = buffer.subarray(0, count);
    buffer = buffer.subarray(count);
    return value;
  };
}
function endpoint(port: number) {
  const value = Buffer.from([1, 127, 0, 0, 1, 0, 0]);
  value.writeUInt16BE(port, 5);
  return value;
}
async function socks(port: number, command: number, target: number) {
  const socket = track(createConnection({ host: "127.0.0.1", port }));
  const read = reader(socket);
  await once(socket, "connect");
  socket.write(Buffer.from([5, 1, 0]));
  assert.deepEqual(await read(2), Buffer.from([5, 0]));
  socket.write(Buffer.concat([Buffer.from([5, command, 0]), endpoint(target)]));
  const header = await read(4);
  assert.equal(header[0], 5);
  assert.equal(header[1], 0, "SOCKS CONNECT/UDP association must succeed");
  assert.ok([1, 3, 4].includes(header[3]));
  await read(header[3] === 1 ? 4 : header[3] === 4 ? 16 : (await read(1))[0]);
  return { socket, read, port: (await read(2)).readUInt16BE(0) };
}
const tcpEcho = createServer((socket) => {
  track(socket);
  socket.on("data", (bytes) => socket.write(bytes));
});
const udpEcho = createSocket("udp4");
udpEcho.on("message", (data, sender) => {
  assert.equal(sender.address, "127.0.0.1");
  udpEcho.send(data, sender.port, sender.address);
});
async function transfer(port: number) {
  const tcp = await socks(port, 1, (tcpEcho.address() as AddressInfo).port);
  try {
    const bytes = randomBytes(32768);
    tcp.socket.write(bytes);
    assert.deepEqual(await tcp.read(bytes.length), bytes);
  } finally {
    tcp.socket.destroy();
  }
  const udp = createSocket("udp4");
  udp.bind(0, "127.0.0.1");
  await once(udp, "listening");
  let association: Awaited<ReturnType<typeof socks>> | undefined;
  try {
    association = await socks(
      port,
      3,
      (udp.address() as import("node:net").AddressInfo).port,
    );
    const bytes = randomBytes(512);
    const reply = Promise.race([
      once(udp, "message"),
      delay(8000, undefined, { ref: false }).then(() => {
        throw new Error("UDP echo timeout");
      }),
    ]);
    udp.send(
      Buffer.concat([
        Buffer.from([0, 0, 0]),
        endpoint((udpEcho.address() as import("node:net").AddressInfo).port),
        bytes,
      ]),
      association.port,
      "127.0.0.1",
    );
    const [data, sender] = await reply;
    assert.equal(sender.address, "127.0.0.1");
    assert.equal(data[3], 1);
    assert.equal(
      data.readUInt16BE(8),
      (udpEcho.address() as import("node:net").AddressInfo).port,
    );
    assert.deepEqual(data.subarray(10), bytes);
  } finally {
    association?.socket.destroy();
    udp.close();
  }
}
try {
  const versions = {
    singbox: run(sing, ["version"]),
    mihomo: run(mihomo, ["-v"]),
  };
  const key = join(temporary, "key.pem"),
    certificate = join(temporary, "cert.pem");
  run("openssl", [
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
  ]);
  const pem = await readFile(certificate, "utf8");
  tcpEcho.listen(0, "127.0.0.1");
  udpEcho.bind(0, "127.0.0.1");
  await Promise.all([once(tcpEcho, "listening"), once(udpEcho, "listening")]);
  const fixtures: Fixture[] = [
    ...["vmess", "vless", "trojan", "anytls"].map((protocol) => ({
      name: `QQ uTLS ${protocol}`,
      protocol,
      tls: { enabled: true, server_name: "localhost", fingerprint: "qq" },
    })),
    ...["vmess", "vless", "trojan"].map((protocol) => ({
      name: `H2 ${protocol} multi-host + iOS`,
      protocol,
      transport: {
        kind: "h2",
        path: "/h2/native/",
        hosts: ["first.example.test", "second.example.test"],
      },
      tls: { enabled: true, server_name: "localhost", fingerprint: "ios" },
    })),
    {
      name: "AES-192-GCM",
      protocol: "shadowsocks",
      cipher: "aes-192-gcm",
      tls: { enabled: false },
    },
    {
      name: "TUIC heartbeat 17s + 0-RTT",
      protocol: "tuic",
      tuic: { heartbeat: "17s", zero_rtt_handshake: true },
    },
    {
      name: "AnyTLS session pool + iOS",
      protocol: "anytls",
      anytls: {
        idle_session_check_interval: "17s",
        idle_session_timeout: "43s",
        min_idle_session: 7,
      },
      tls: { enabled: true, server_name: "localhost", fingerprint: "ios" },
    },
  ];
  for (const [index, fixture] of fixtures.entries()) {
    const serverPort = await freePort(fixture.protocol === "tuic");
    const credential = randomUUID();
    const node = {
      id: index + 1,
      host: "127.0.0.1",
      port: serverPort,
      tls: { enabled: true, server_name: "localhost" },
      transport: { kind: "tcp" },
      ...fixture,
    };
    const inbound: NativeListener = {
      type: fixture.protocol,
      listen: "127.0.0.1",
      listen_port: serverPort,
    };
    if (fixture.protocol === "shadowsocks")
      Object.assign(inbound, {
        method: "aes-192-gcm",
        users: [{ name: "fixture", password: credential }],
      });
    else {
      inbound.tls = {
        enabled: true,
        server_name: "localhost",
        certificate_path: certificate,
        key_path: key,
        alpn:
          fixture.protocol === "tuic"
            ? ["h3"]
            : fixture.transport
              ? ["h2"]
              : [],
      };
      inbound.users = [
        {
          name: "fixture",
          ...(["vmess", "vless", "tuic"].includes(fixture.protocol)
            ? { uuid: credential }
            : {}),
          ...(["trojan", "tuic", "anytls"].includes(fixture.protocol)
            ? { password: credential }
            : {}),
        },
      ];
      if (fixture.transport)
        inbound.transport = {
          type: "http",
          host: required(fixture.transport.hosts).map((host) => required(host)),
          path: required(fixture.transport.path),
        };
      if (fixture.protocol === "tuic")
        Object.assign(inbound, {
          congestion_control: "bbr",
          zero_rtt_handshake: true,
        });
    }
    const serverFile = join(temporary, `server-${index}.json`);
    await writeFile(
      serverFile,
      JSON.stringify({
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
      }),
      { mode: 0o600 },
    );
    run(sing, ["check", "-c", serverFile]);
    const server = await start(
      sing,
      ["run", "-c", serverFile],
      /sing-box started/,
      fixture.name,
    );
    try {
      for (const format of ["sing_box", "clash"] as const) {
        const rendered = JSON.parse(
          generate_subscription(
            JSON.stringify({ format, credential, nodes: [node] }),
          ),
        );
        if (
          fixture.transport?.kind === "h2" &&
          ["trojan", "vless"].includes(fixture.protocol) &&
          format === "clash"
        ) {
          assert.equal(
            rendered.count,
            0,
            "Mihomo must filter H2 combinations that cannot preserve TCP and UDP",
          );
          assert.equal(rendered.warnings.length, 1);
          continue;
        }
        assert.equal(rendered.count, 1);
        const config: ClientDocument = JSON.parse(rendered.content);
        const clientPort = await freePort();
        if (format === "sing_box") {
          config.inbounds = [
            {
              type: "socks",
              tag: "local-socks",
              listen: "127.0.0.1",
              listen_port: clientPort,
            },
          ];
          required(config.log).level = "info";
          const outbound: ClientProxy = required(required(config.outbounds)[2]);
          config.route = { final: outbound.tag };
          if (fixture.protocol !== "shadowsocks")
            required(outbound.tls).certificate = [pem];
          if (fixture.protocol === "tuic") {
            assert.equal(outbound.heartbeat, "17s");
            assert.equal(outbound.zero_rtt_handshake, true);
          }
          if (fixture.tls?.fingerprint)
            assert.equal(
              required(required(outbound.tls).utls).fingerprint,
              fixture.tls.fingerprint,
            );
          if (fixture.anytls) {
            assert.equal(outbound.idle_session_timeout, "43s");
            assert.equal(outbound.min_idle_session, 7);
          }
        } else {
          Object.assign(config, {
            "mixed-port": clientPort,
            "allow-lan": false,
            "bind-address": "127.0.0.1",
            "log-level": "info",
            "find-process-mode": "off",
            dns: { enable: false },
            rules: [`MATCH,${required(required(config.proxies)[0]).name}`],
            tls: { "custom-certifactes": [pem] },
          });
          if (fixture.protocol === "tuic") {
            assert.equal(
              required(required(config.proxies)[0])["heartbeat-interval"],
              17000,
            );
            assert.equal(
              required(required(config.proxies)[0])["reduce-rtt"],
              true,
            );
          }
          if (fixture.tls?.fingerprint)
            assert.equal(
              required(required(config.proxies)[0])["client-fingerprint"],
              fixture.tls.fingerprint,
            );
          if (fixture.anytls) {
            assert.equal(
              required(required(config.proxies)[0])["idle-session-timeout"],
              43,
            );
            assert.equal(
              required(required(config.proxies)[0])["min-idle-session"],
              7,
            );
          }
        }
        const file = join(temporary, `client-${index}-${format}.json`);
        const work = join(temporary, `work-${index}-${format}`);
        await mkdir(work, { mode: 0o700 });
        await writeFile(file, JSON.stringify(config), { mode: 0o600 });
        run(
          format === "sing_box" ? sing : mihomo,
          format === "sing_box"
            ? ["check", "-c", file]
            : ["-t", "-d", work, "-f", file],
        );
        const client = await start(
          format === "sing_box" ? sing : mihomo,
          format === "sing_box"
            ? ["run", "-c", file]
            : ["-d", work, "-f", file],
          format === "sing_box"
            ? /sing-box started/
            : /Start initial compatible provider PROXY/,
          `${fixture.name}/${format}`,
        );
        try {
          await waitForSocksListener(clientPort);
          await transfer(clientPort);
          // A second connection exercises reuse/resumption without claiming an RTT measurement.
          if (["tuic", "anytls"].includes(fixture.protocol))
            await transfer(clientPort);
          results.push({
            name: fixture.name,
            format,
            parsed: true,
            tcp: true,
            udp: true,
          });
          console.log(
            `✓ ${format}: ${fixture.name}, verified TLS where applicable, TCP + UDP`,
          );
        } catch (error) {
          throw new Error(
            `${fixture.name}/${format}: ${error}\nCLIENT:\n${client.log()}\nSERVER:\n${server.log()}`,
          );
        } finally {
          await stop(client.child);
          await writeFile(
            join(artifacts, `${index}-${format}.log`),
            client.log(),
            { mode: 0o600 },
          );
        }
      }
    } finally {
      await stop(server.child);
    }
  }
  await writeFile(
    join(artifacts, "results.json"),
    JSON.stringify(
      {
        versions,
        results,
        limitations: [
          "All endpoints are 127.0.0.1 with ephemeral credentials/certificates.",
          "No claim of exact 0-RTT handshake timing or idle-pool eviction timing.",
          "No remote Xboard-Node installation or public-network validation.",
        ],
      },
      null,
      2,
    ),
  );
  console.log(
    `${results.length} native configurations and TCP/UDP loopbacks passed; results in ${artifacts}`,
  );
} finally {
  for (const socket of sockets) socket.destroy();
  for (const child of [...children]) await stop(child);
  if (tcpEcho.listening)
    await new Promise<void>((resolve) => tcpEcho.close(() => resolve()));
  try {
    udpEcho.close();
  } catch {}
  await rm(temporary, { recursive: true, force: true });
}
