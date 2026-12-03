import type { FixtureSocket } from "./protocol-fixtures.ts";
import type { FixtureProcess } from "./protocol-fixtures.ts";
import { required } from "./test-types.ts";
import type { SubscriptionOutput } from "../packages/contracts/src/index.ts";
import type { ProtocolFixture } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { createServer, createConnection } from "node:net";
import { createSocket } from "node:dgram";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { waitForSocksListener } from "./native-client-helpers.ts";
import {
  initSync,
  generate_subscription,
  ss2022_user_key,
} from "../packages/wasm/generated/xboard_wasm.js";
const sing = process.env.SING_BOX_BIN,
  mihomo = process.env.MIHOMO_BIN,
  plugin = process.env.V2RAY_PLUGIN_BIN;
assert.ok(
  sing && mihomo && plugin,
  "Set SING_BOX_BIN, MIHOMO_BIN and V2RAY_PLUGIN_BIN to official binaries",
);
initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const temp = await mkdtemp(join(tmpdir(), "xboard-sip003-"));
const children = new Set<import("node:child_process").ChildProcess>(),
  sockets = new Set<FixtureSocket>(),
  servers = new Set<import("node:net").Server>(),
  results = [];
let tcpEcho: import("node:net").Server | undefined;
let udpEcho: import("node:dgram").Socket | undefined;
function tracked<T extends FixtureSocket>(socket: T) {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  return socket;
}
async function freePort() {
  const s = createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const p = (s.address() as import("node:net").AddressInfo).port;
  await new Promise((r) => s.close(r));
  return p;
}
function start(binary: string, args: string[], env = {}) {
  const p = spawn(binary, args, {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(p);
  let log = "";
  const trackedProcess = Object.assign(p, { fixtureLog: () => log });
  for (const s of [p.stdout, p.stderr])
    s.on("data", (v) => (log = (log + v).slice(-15000)));
  return trackedProcess;
}
async function waitPort(port: number, child: FixtureProcess) {
  const until = Date.now() + 5000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(child.fixtureLog());
    try {
      await new Promise<void>((r, j) => {
        const s = createConnection({ host: "127.0.0.1", port });
        s.once("error", j);
        s.once("connect", () => {
          s.destroy();
          r();
        });
      });
      return;
    } catch {
      await delay(25);
    }
  }
  throw new Error("Listener not ready: " + child.fixtureLog());
}
async function stop(p: import("node:child_process").ChildProcess) {
  if (p.exitCode === null && p.signalCode === null) {
    p.kill("SIGTERM");
    await Promise.race([once(p, "exit"), delay(1000)]);
    if (p.exitCode === null && p.signalCode === null) {
      p.kill("SIGKILL");
      await once(p, "exit");
    }
  }
  children.delete(p);
}
async function check(binary: string, args: string[]) {
  const p = spawnSync(binary, args, { encoding: "utf8", timeout: 15000 });
  assert.equal(p.status, 0, p.stdout + p.stderr);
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
      randomBytes(98304),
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

function render(
  format: string,
  node: ProtocolFixture,
  credential: string,
): SubscriptionOutput {
  return JSON.parse(
    generate_subscription(
      JSON.stringify({ format, credential, nodes: [node] }),
    ),
  );
}

try {
  const key = join(temp, "key.pem"),
    cert = join(temp, "cert.pem");
  await check("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-sha256",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=ws.example.test",
    "-addext",
    "subjectAltName=DNS:ws.example.test,IP:127.0.0.1,IP:::1",
    "-keyout",
    key,
    "-out",
    cert,
  ]);
  const certPEM = await readFile(cert, "utf8");
  tcpEcho = createServer((s) => {
    tracked(s);
    s.on("error", () => {});
    s.on("data", (v) => s.write(v));
  });
  tcpEcho.listen(0, "127.0.0.1");
  await once(tcpEcho, "listening");
  udpEcho = createSocket("udp4");
  udpEcho.on("message", (v, p) =>
    required(udpEcho).send(v, p.port, "127.0.0.1"),
  );
  udpEcho.bind(0, "127.0.0.1");
  await once(udpEcho, "listening");
  const ciphers = [
    "aes-128-gcm",
    "aes-256-gcm",
    "chacha20-ietf-poly1305",
    "2022-blake3-aes-128-gcm",
    "2022-blake3-aes-256-gcm",
  ];
  const cases = ciphers.flatMap((cipher) =>
    [false, true].flatMap((tls) =>
      [false, true].map((mux) => ({
        cipher,
        tls,
        mux,
        host: "ws.example.test",
        path: "/ws;a=b",
      })),
    ),
  );
  cases.push(
    {
      cipher: "aes-128-gcm",
      tls: true,
      mux: true,
      host: "127.0.0.1",
      path: "/ip",
    },
    {
      cipher: "aes-128-gcm",
      tls: true,
      mux: false,
      host: "::1",
      path: "/ipv6",
    },
  );
  for (const tls of [false, true])
    cases.push({
      cipher: "aes-128-gcm",
      tls,
      mux: false,
      host: "ws.example.test",
      path: "/!$&'()*+,;=:@-_.~/",
    });
  if (process.argv.includes("--smoke")) cases.splice(1);
  if (process.argv.includes("--boundaries-only"))
    cases.splice(0, cases.length - 2);
  for (const [i, test] of cases.entries()) {
    const credentials = [randomUUID(), randomUUID()],
      is2022 = test.cipher.startsWith("2022-"),
      serverKey = is2022
        ? randomBytes(test.cipher.includes("128") ? 16 : 32).toString("base64")
        : null;
    const publicPort = await freePort(),
      innerPort = await freePort(),
      pluginPort = test.tls ? publicPort : await freePort(),
      captured: string[] = [];
    const node = {
      id: i + 1,
      name: "sip003-fixture",
      protocol: "shadowsocks",
      host: "127.0.0.1",
      port: publicPort,
      cipher: test.cipher,
      tls: { enabled: false },
      transport: { kind: "tcp" },
      ...(is2022 ? { ss2022: { server_key: required(serverKey) } } : {}),
      sip003: {
        enabled: true,
        host: test.host,
        path: test.path,
        tls: test.tls,
        mux: test.mux,
      },
    };
    const ss = {
      type: "shadowsocks",
      listen: "127.0.0.1",
      method: test.cipher,
      password: serverKey ?? credentials[0],
      ...(is2022
        ? {
            users: credentials.map((c, j) => ({
              name: "fixture-" + j,
              password: ss2022_user_key(test.cipher, c),
            })),
          }
        : {}),
    };
    const serverConfig = {
      log: { level: "info" },
      inbounds: [
        { ...ss, tag: "tcp", network: "tcp", listen_port: innerPort },
        { ...ss, tag: "udp", network: "udp", listen_port: publicPort },
      ],
      outbounds: [{ type: "direct", tag: "direct" }],
      route: { final: "direct" },
    };
    const serverFile = join(temp, `server-${i}.json`);
    await writeFile(serverFile, JSON.stringify(serverConfig));
    await check(sing, ["check", "-c", serverFile]);
    const server = start(sing, ["run", "-c", serverFile]);
    await waitPort(innerPort, server);
    const uri = new URL(
      Buffer.from(
        render("base64", node, required(credentials[0])).content,
        "base64",
      ).toString(),
    );
    assert.ok(
      required(uri.searchParams.get("plugin")).startsWith("v2ray-plugin;"),
    );
    const options = required(uri.searchParams.get("plugin")).slice(
      "v2ray-plugin;".length,
    );
    const pluginServer = start(plugin, [], {
      SS_REMOTE_HOST: "127.0.0.1",
      SS_REMOTE_PORT: String(pluginPort),
      SS_LOCAL_HOST: "127.0.0.1",
      SS_LOCAL_PORT: String(innerPort),
      SS_PLUGIN_OPTIONS:
        options +
        ";server;loglevel=info" +
        (test.tls ? `;cert=${cert};key=${key}` : ""),
    });
    await waitPort(pluginPort, pluginServer);
    let capture;
    if (!test.tls) {
      capture = createServer((s) => {
        tracked(s);
        const target = tracked(
          createConnection({ host: "127.0.0.1", port: pluginPort }),
        );
        s.on("error", () => target.destroy());
        target.on("error", () => s.destroy());
        let header: string | null = "";
        s.on("data", (v) => {
          if (header === null) return;
          header += v.toString("latin1");
          if (header.includes("\r\n\r\n")) {
            captured.push(required(header.split("\r\n\r\n")[0]));
            header = null;
          }
        });
        s.pipe(target).pipe(s);
      });
      servers.add(capture);
      capture.listen(publicPort, "127.0.0.1");
      await once(capture, "listening");
    }
    try {
      for (const [j, format] of ["clash", "sing_box"].entries()) {
        const credential = credentials[is2022 ? j : 0],
          port = await freePort(),
          out = render(format, node, required(credential));
        assert.equal(out.count, 1, out.warnings.join(";"));
        const config = JSON.parse(out.content);
        if (format === "clash")
          Object.assign(config, {
            "mixed-port": port,
            "allow-lan": false,
            "bind-address": "127.0.0.1",
            mode: "rule",
            "log-level": "info",
            tls: { "custom-certifactes": [certPEM] },
          });
        else {
          config.inbounds = [
            {
              type: "mixed",
              tag: "in",
              listen: "127.0.0.1",
              listen_port: port,
            },
          ];
          config.log = { level: "info" };
        }
        const file = join(temp, `${i}-${format}.json`);
        await writeFile(file, JSON.stringify(config));
        await check(
          format === "clash" ? mihomo : sing,
          format === "clash"
            ? ["-t", "-f", file, "-d", temp]
            : ["check", "-c", file],
        );
        const client = start(
          format === "clash" ? mihomo : sing,
          format === "clash" ? ["-f", file, "-d", temp] : ["run", "-c", file],
          { SSL_CERT_FILE: cert },
        );
        try {
          await waitForSocksListener(port);
          await transfer(
            port,
            (tcpEcho.address() as import("node:net").AddressInfo).port,
            (udpEcho.address() as import("node:net").AddressInfo).port,
            `${test.cipher}:${test.tls}:${test.mux}:${format}`,
          );
          if (!test.tls) {
            const h = captured.at(-1);
            const requestPath = /^GET (\S+) HTTP\/1\.1\r\n/.exec(h ?? "")?.[1];
            assert.equal(decodeURIComponent(requestPath ?? ""), test.path, h);
            assert.ok(h?.toLowerCase().includes(`\r\nhost: ${test.host}`), h);
          }
          results.push({
            format,
            ...test,
            tcp: true,
            udp: true,
            udpTransport: "native-shadowsocks",
            ...(is2022 ? { user: j } : {}),
          });
          console.log(
            `✓ ${format} ${test.cipher} ${test.tls ? "WSS verified" : "WS captured"} mux=${test.mux} host=${test.host}: TCP + native UDP`,
          );
        } catch (error) {
          throw new Error(
            `${String(error)}\nclient: ${client.fixtureLog()}\nplugin: ${pluginServer.fixtureLog()}\nserver: ${server.fixtureLog()}`,
          );
        } finally {
          await stop(client);
        }
      }
    } finally {
      await stop(pluginServer);
      await stop(server);
      if (capture) {
        for (const s of sockets) if ("destroy" in s) s.destroy();
        await new Promise((r) => capture.close(r));
        servers.delete(capture);
      }
    }
  }
  // Both clients must enforce WSS authentication; a trusted certificate for a different name must fail.
  for (const format of ["clash", "sing_box"]) {
    const publicPort = await freePort(),
      innerPort = await freePort(),
      credential = randomUUID(),
      node = {
        id: 1,
        name: "wrong-cert",
        protocol: "shadowsocks",
        host: "127.0.0.1",
        port: publicPort,
        cipher: "aes-128-gcm",
        tls: { enabled: false },
        sip003: {
          enabled: true,
          host: "wrong.example.test",
          path: "/reject",
          tls: true,
          mux: false,
        },
      };
    const pluginServer = start(plugin, [
      "-server",
      "-localAddr",
      "127.0.0.1",
      "-localPort",
      String(publicPort),
      "-remoteAddr",
      "127.0.0.1",
      "-remotePort",
      String(innerPort),
      "-tls",
      "-host",
      "ws.example.test",
      "-path",
      "/reject",
      "-mux",
      "0",
      "-cert",
      cert,
      "-key",
      key,
    ]);
    await waitPort(publicPort, pluginServer);
    const config = JSON.parse(render(format, node, credential).content),
      port = await freePort();
    if (format === "clash")
      Object.assign(config, {
        "mixed-port": port,
        "bind-address": "127.0.0.1",
        mode: "rule",
        "log-level": "debug",
        tls: { "custom-certifactes": [certPEM] },
      });
    else {
      config.inbounds = [
        { type: "mixed", listen: "127.0.0.1", listen_port: port },
      ];
      config.log = { level: "debug" };
    }
    const file = join(temp, `refuse-${format}.json`);
    await writeFile(file, JSON.stringify(config));
    const client = start(
      format === "clash" ? mihomo : sing,
      format === "clash" ? ["-f", file, "-d", temp] : ["run", "-c", file],
      { SSL_CERT_FILE: cert },
    );
    try {
      await waitForSocksListener(port);
      await assert.rejects(
        transfer(
          port,
          (tcpEcho.address() as import("node:net").AddressInfo).port,
          (udpEcho.address() as import("node:net").AddressInfo).port,
          "wrong-cert",
          true,
        ),
      );
      for (
        let until = Date.now() + 1000;
        !/certificate|x509/i.test(client.fixtureLog()) && Date.now() < until;
      )
        await delay(20);
      assert.match(client.fixtureLog(), /certificate|x509/i);
      results.push({
        format,
        certificateRejected: true,
        reason: client
          .fixtureLog()
          .split("\n")
          .find((line) => /certificate|x509/i.test(line))
          ?.replace(/\x1b\[[0-9;]*m/g, ""),
      });
      console.log(`✓ ${format} rejects mismatched WSS certificate`);
    } finally {
      await stop(client);
      await stop(pluginServer);
    }
  }
  if (process.env.VERIFICATION_DIR) {
    await mkdir(process.env.VERIFICATION_DIR, { recursive: true });
    await writeFile(
      join(process.env.VERIFICATION_DIR, "sip003-native-results.json"),
      JSON.stringify(results, null, 2) + "\n",
    );
    const binary = async (path: string, args: string[]) => {
      const result = spawnSync(path, args, {
        encoding: "utf8",
        timeout: 10000,
      });
      assert.equal(result.status, 0, result.stderr);
      return {
        version: result.stdout.trim(),
        sha256: createHash("sha256")
          .update(await readFile(path))
          .digest("hex"),
      };
    };
    await writeFile(
      join(process.env.VERIFICATION_DIR, "sip003-native-environment.json"),
      JSON.stringify(
        {
          completed_at: new Date().toISOString(),
          node: process.version,
          mihomo: await binary(mihomo, ["-v"]),
          sing_box: await binary(sing, ["version"]),
          v2ray_plugin: await binary(plugin, ["-version"]),
          wasm_sha256: createHash("sha256")
            .update(
              await readFile(
                new URL(
                  "../packages/wasm/generated/xboard_wasm_bg.wasm",
                  import.meta.url,
                ),
              ),
            )
            .digest("hex"),
          script_sha256: createHash("sha256")
            .update(await readFile(new URL(import.meta.url)))
            .digest("hex"),
        },
        null,
        2,
      ) + "\n",
    );
  }
  console.log(
    `${results.filter((r) => "tcp" in r && r.tcp).length} SIP003 TCP/UDP loopbacks and ${results.filter((r) => r.certificateRejected).length} certificate refusals passed; only localhost, ephemeral users and explicitly trusted test certificates.`,
  );
} finally {
  for (const p of children) await stop(p);
  for (const s of sockets) if ("destroy" in s) s.destroy();
  for (const s of servers) await new Promise((r) => s.close(r));
  if (tcpEcho) await new Promise((r) => required(tcpEcho).close(r));
  udpEcho?.close();
  await rm(temp, { recursive: true, force: true });
}
