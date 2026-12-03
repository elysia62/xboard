import type { FixtureSocket } from "./protocol-fixtures.ts";
import { required } from "./test-types.ts";
import type { ProxyStatus, NativeListener } from "./protocol-fixtures.ts";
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
} from "../packages/wasm/generated/xboard_wasm.js";
const mihomo = process.env.MIHOMO_BIN,
  sing = process.env.SING_BOX_BIN;
assert.ok(
  mihomo && sing,
  "Set MIHOMO_BIN and SING_BOX_BIN to official binaries",
);
const wasmPath = new URL(
  "../packages/wasm/generated/xboard_wasm_bg.wasm",
  import.meta.url,
);
initSync({ module: await readFile(wasmPath) });
const temporary = await mkdtemp(join(tmpdir(), "xboard-basic-proxies-")),
  children = new Set<import("node:child_process").ChildProcess>(),
  sockets = new Set<FixtureSocket>(),
  results: {
    protocol: string;
    tls: boolean;
    name?: string;
    kind?: string;
    format?: string;
    tcp?: boolean;
    udp?: boolean;
    certificateRejected?: boolean;
    wrongAuthRejected?: boolean;
    trusted?: boolean;
    [key: string]: unknown;
  }[] = [];
let tcpEcho: import("node:net").Server | undefined,
  udpEcho: import("node:dgram").Socket | undefined,
  tcpPayloads = 0,
  udpPayloads = 0;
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
  const process = spawn(binary, args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...globalThis.process.env,
      SSL_CERT_FILE: join(temporary, "cert.pem"),
    },
  });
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
      randomBytes(98304),
    ]);
    connection.socket.write(payload);
    assert.deepEqual(
      await connection.read(payload.length).catch((e) => {
        throw new Error(`TCP echo payload: ${String(e)}`);
      }),
      payload,
    );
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
function check(bin: string, args: string[]) {
  const p = spawnSync(bin, args, { encoding: "utf8", timeout: 15000 });
  assert.equal(p.status, 0, p.stdout + p.stderr);
}
async function certificate() {
  const cert = join(temporary, "cert.pem"),
    key = join(temporary, "key.pem");
  check("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-sha256",
    "-days",
    "1",
    "-subj",
    "/CN=proxy.example.test",
    "-addext",
    "subjectAltName=DNS:proxy.example.test",
    "-keyout",
    key,
    "-out",
    cert,
  ]);
  return {
    cert: await readFile(cert, "utf8"),
    key: await readFile(key, "utf8"),
  };
}

try {
  const cert = await certificate();
  tcpEcho = createServer((s) => {
    tracked(s);
    s.on("error", () => {});
    s.on("data", (v) => {
      tcpPayloads++;
      s.write(v);
    });
  });
  tcpEcho.listen(0, "127.0.0.1");
  await once(tcpEcho, "listening");
  udpEcho = createSocket("udp4");
  udpEcho.on("message", (v, p) => {
    udpPayloads++;
    required(udpEcho).send(v, p.port, "127.0.0.1");
  });
  udpEcho.bind(0, "127.0.0.1");
  await once(udpEcho, "listening");
  const cases = [
    { protocol: "socks", tls: false },
    { protocol: "socks", tls: true },
    { protocol: "http", tls: false },
    { protocol: "http", tls: true },
  ];
  if (process.argv.includes("--smoke")) cases.splice(1);
  for (const [i, test] of cases.entries()) {
    const user = randomUUID(),
      port = await freePort(),
      name = `${test.protocol} ${test.tls ? "TLS" : "plain"}`;
    const node = {
      id: i + 1,
      name,
      protocol: test.protocol,
      host:
        test.protocol === "socks" && test.tls
          ? "proxy.example.test"
          : "127.0.0.1",
      port,
      tls: {
        enabled: test.tls,
        server_name: test.tls ? "proxy.example.test" : "",
        insecure: false,
      },
    };
    const listener: NativeListener = {
      name: "fixture",
      type: test.protocol,
      listen: "127.0.0.1",
      port,
      users: [{ username: user, password: user }],
      ...(test.protocol === "socks" ? { udp: true } : {}),
      ...(test.tls ? { certificate: cert.cert, "private-key": cert.key } : {}),
    };
    const serverConfig = {
      "log-level": "debug",
      listeners: [listener],
      rules: [
        `AND,((DST-PORT,${(tcpEcho.address() as import("node:net").AddressInfo).port}),(IP-CIDR,127.0.0.1/32)),DIRECT`,
        `AND,((DST-PORT,${(udpEcho.address() as import("node:net").AddressInfo).port}),(IP-CIDR,127.0.0.1/32)),DIRECT`,
        "MATCH,REJECT",
      ],
    };
    const sf = join(temporary, `server-${i}.json`);
    const serverWork = join(temporary, `server-work-${i}`);
    await mkdir(serverWork, { mode: 0o700 });
    await writeFile(sf, JSON.stringify(serverConfig));
    check(mihomo, ["-t", "-d", serverWork, "-f", sf]);
    const server = await start(
      mihomo,
      ["-d", serverWork, "-f", sf],
      /proxy listening at/,
    );
    try {
      const kinds =
        test.protocol === "socks" && test.tls
          ? ["mihomo"]
          : ["mihomo", "sing-box"];
      if (test.protocol === "socks" && test.tls)
        assert.equal(render("sing_box", node, user).count, 0);
      for (const kind of kinds) {
        async function clientConfig(n = node) {
          const rendered = render(
            kind === "mihomo" ? "clash" : "sing_box",
            n,
            user,
          );
          assert.equal(rendered.count, 1);
          const config = JSON.parse(rendered.content),
            socksPort = await freePort();
          const outbound =
            kind === "mihomo"
              ? config.proxies[0]
              : config.outbounds.find(
                  (p: import("./protocol-fixtures.ts").ClientProxy) =>
                    p.type === test.protocol,
                );
          assert.equal(outbound.username, user);
          assert.equal(outbound.password, user);
          if (test.tls) {
            assert.equal(
              kind === "mihomo" ? outbound.tls : outbound.tls.enabled,
              true,
            );
            assert.equal(
              kind === "mihomo"
                ? outbound["skip-cert-verify"]
                : outbound.tls.insecure,
              false,
            );
          }
          if (kind === "mihomo")
            Object.assign(config, {
              "mixed-port": socksPort,
              "bind-address": "127.0.0.1",
              mode: "rule",
              "log-level": "debug",
              "external-controller": `127.0.0.1:${await freePort()}`,
              secret: randomUUID(),
              hosts: {
                "proxy.example.test": "127.0.0.1",
                "wrong.example.test": "127.0.0.1",
              },
              tls: { "custom-certifactes": [cert.cert] },
            });
          else
            Object.assign(config, {
              log: { level: "info" },
              inbounds: [
                { type: "socks", listen: "127.0.0.1", listen_port: socksPort },
              ],
              certificate: { certificate: [cert.cert] },
            });
          return { config, socksPort, outbound };
        }
        async function run(
          config: import("./protocol-fixtures.ts").ClientDocument,
          socksPort: number,
          label: string,
          action: (
            client: import("./protocol-fixtures.ts").FixtureProcess,
          ) => Promise<void>,
        ) {
          const cf = join(temporary, `client-${i}-${kind}-${label}.json`);
          const work = join(temporary, `client-work-${i}-${kind}-${label}`);
          await mkdir(work, { mode: 0o700 });
          await writeFile(cf, JSON.stringify(config));
          check(
            required(kind === "mihomo" ? mihomo : sing),
            kind === "mihomo"
              ? ["-t", "-d", work, "-f", cf]
              : ["check", "-c", cf],
          );
          const client = await start(
            required(kind === "mihomo" ? mihomo : sing),
            kind === "mihomo" ? ["-d", work, "-f", cf] : ["run", "-c", cf],
            kind === "mihomo"
              ? /Mixed\(http\+socks\) proxy listening/
              : /started/,
          );
          try {
            await waitForSocksListener(socksPort);
            if (kind === "mihomo") {
              let ready = false;
              for (let attempt = 0; attempt < 120; attempt++) {
                const response = await fetch(
                  `http://${config["external-controller"]}/proxies/PROXY`,
                  {
                    headers: { authorization: `Bearer ${config.secret}` },
                    signal: AbortSignal.timeout(1000),
                  },
                );
                const state = (await response.json()) as ProxyStatus;
                if (
                  response.ok &&
                  state.now === required(required(config.proxies)[0]).name &&
                  state.all?.includes(state.now)
                ) {
                  ready = true;
                  break;
                }
                await delay(25);
              }
              assert.ok(
                ready,
                "Mihomo generated proxy group must be active before transfer",
              );
            }
            await action(client);
          } catch (e) {
            await delay(100);
            throw new Error(
              `${name}/${kind}/${label}: ${String(e)}\nclient: ${client.fixtureLog()}\nserver: ${server.fixtureLog()}`,
            );
          } finally {
            await stop(client);
          }
        }
        const positive = await clientConfig();
        await run(positive.config, positive.socksPort, "positive", async () => {
          await transfer(
            positive.socksPort,
            (required(tcpEcho).address() as import("node:net").AddressInfo)
              .port,
            (required(udpEcho).address() as import("node:net").AddressInfo)
              .port,
            name,
            test.protocol === "http",
          );
          results.push({
            kind,
            ...test,
            tcp: true,
            udp: test.protocol !== "http",
          });
          console.log(
            `✓ ${kind}: ${name} real ${test.protocol === "http" ? "CONNECT TCP" : "TCP+UDP"}`,
          );
        });
        {
          const bad = await clientConfig();
          bad.outbound.password = randomUUID();
          await run(
            bad.config,
            bad.socksPort,
            "wrong-password",
            async (client) => {
              const before = tcpPayloads;
              await assert.rejects(
                transfer(
                  bad.socksPort,
                  (
                    required(
                      tcpEcho,
                    ).address() as import("node:net").AddressInfo
                  ).port,
                  (
                    required(
                      udpEcho,
                    ).address() as import("node:net").AddressInfo
                  ).port,
                  "bad-password",
                  true,
                ),
              );
              assert.equal(
                tcpPayloads,
                before,
                "Bad credentials must not deliver data",
              );
              assert.ok(client.fixtureLog().length > 0);
              results.push({ kind, ...test, passwordRejected: true });
              console.log(`✓ ${kind}: ${name} incorrect password rejected`);
            },
          );
        }
        if (test.tls) {
          const badNode = structuredClone(node);
          badNode.tls.server_name = "wrong.example.test";
          if (test.protocol === "socks") badNode.host = "wrong.example.test";
          const bad = await clientConfig(badNode);
          await run(
            bad.config,
            bad.socksPort,
            "wrong-certificate",
            async (client) => {
              const before = tcpPayloads;
              await assert.rejects(
                transfer(
                  bad.socksPort,
                  (
                    required(
                      tcpEcho,
                    ).address() as import("node:net").AddressInfo
                  ).port,
                  (
                    required(
                      udpEcho,
                    ).address() as import("node:net").AddressInfo
                  ).port,
                  "wrong-certificate",
                  true,
                ),
              );
              assert.equal(tcpPayloads, before);
              for (
                let attempt = 0;
                attempt < 80 && !/x509|certificate/i.test(client.fixtureLog());
                attempt++
              ) {
                await delay(25);
              }
              assert.match(client.fixtureLog(), /x509|certificate/i);
              results.push({ kind, ...test, certificateRejected: true });
              console.log(
                `✓ ${kind}: ${name} incorrect certificate name rejected`,
              );
            },
          );
        }
      }
    } finally {
      await stop(server);
    }
  }
  if (process.env.VERIFICATION_DIR) {
    const dir = process.env.VERIFICATION_DIR;
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "basic-proxies-results.json"),
      JSON.stringify(results, null, 2) + "\n",
    );
    const hash = async (p: string | URL) =>
      createHash("sha256")
        .update(await readFile(p))
        .digest("hex");
    const binaries: Record<string, { version: string; sha256: string }> = {};
    for (const [kind, path, args] of [
      ["mihomo", mihomo, ["-v"]],
      ["sing_box", sing, ["version"]],
    ] as const)
      binaries[kind] = {
        version: spawnSync(path, args, { encoding: "utf8" }).stdout.trim(),
        sha256: await hash(path),
      };
    await writeFile(
      join(dir, "basic-proxies-environment.json"),
      JSON.stringify(
        {
          ...binaries,
          wasm_sha256: await hash(wasmPath),
          script_sha256: await hash(new URL(import.meta.url)),
        },
        null,
        2,
      ) + "\n",
    );
  }
  console.log(
    `${results.filter((v) => v.tcp).length} native proxy loops; ${results.filter((v) => v.passwordRejected).length} password refusals; ${results.filter((v) => v.certificateRejected).length} certificate refusals; localhost only.`,
  );
} finally {
  for (const p of children) await stop(p);
  for (const s of sockets) if ("destroy" in s) s.destroy();
  if (tcpEcho) await new Promise((r) => required(tcpEcho).close(r));
  udpEcho?.close();
  await rm(temporary, { recursive: true, force: true });
}
