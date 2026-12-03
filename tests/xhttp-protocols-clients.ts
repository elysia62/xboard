import type { FixtureSocket } from "./protocol-fixtures.ts";
import { required } from "./test-types.ts";
import type { SubscriptionOutput } from "../packages/contracts/src/index.ts";
import type { ProtocolFixture } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import {
  randomBytes,
  randomUUID,
  generateKeyPairSync,
  createHash,
} from "node:crypto";
import { createServer, createConnection } from "node:net";
import { createSecureServer } from "node:http2";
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
const xray = process.env.XRAY_BIN,
  mihomo = process.env.MIHOMO_BIN;
assert.ok(xray && mihomo, "Set XRAY_BIN and MIHOMO_BIN to official cores");
initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const temporary = await mkdtemp(join(tmpdir(), "xboard-xhttp-protocols-")),
  children = new Set<import("node:child_process").ChildProcess>(),
  sockets = new Set<FixtureSocket>(),
  frontends = new Set<import("node:net").Server>(),
  results = [];
let tcpEcho!: import("node:net").Server;
let udpEcho!: import("node:dgram").Socket;
let target: ReturnType<typeof createSecureServer> | undefined;
let tcpPayloads = 0;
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

function outbound(node: ProtocolFixture, user: string, cert: string) {
  const text = Buffer.from(render("base64", node, user).content, "base64")
    .toString()
    .trim();
  let protocol = node.protocol,
    address,
    port,
    security,
    sni,
    fp,
    alpn,
    transport,
    path,
    host,
    mode,
    extra,
    pbk,
    sid;
  if (protocol === "vmess") {
    const p = JSON.parse(
      Buffer.from(text.slice("vmess://".length), "base64").toString(),
    );
    assert.equal(p.id, user);
    assert.equal(p.net, "xhttp");
    assert.equal(p.type, "xhttp");
    ({ add: address, port, sni, fp, path, host, mode } = p);
    transport = p.net;
    security = p.tls || "none";
    alpn = p.alpn ? p.alpn.split(",") : [];
    extra = JSON.parse(p.extra ?? "{}");
  } else {
    const p = new URL(text);
    assert.equal(p.username, user);
    address = p.hostname;
    port = +p.port;
    security = p.searchParams.get("security");
    sni = p.searchParams.get("sni");
    fp = p.searchParams.get("fp");
    alpn = p.searchParams.get("alpn")?.split(",") ?? [];
    transport = p.searchParams.get("type") ?? "tcp";
    path = p.searchParams.get("path");
    host = p.searchParams.get("host");
    mode = p.searchParams.get("mode");
    extra = JSON.parse(p.searchParams.get("extra") ?? "{}");
    pbk = p.searchParams.get("pbk");
    sid = p.searchParams.get("sid");
  }
  const trust = [{ certificate: cert.trim().split("\n"), usage: "verify" }];
  if (extra.downloadSettings?.security === "tls")
    extra.downloadSettings.tlsSettings.certificates = trust;
  return {
    tag: "proxy",
    protocol,
    settings:
      protocol === "trojan"
        ? { servers: [{ address, port: Number(port), password: user }] }
        : {
            vnext: [
              {
                address,
                port: Number(port),
                users: [
                  {
                    id: user,
                    ...(protocol === "vless"
                      ? { encryption: "none" }
                      : { security: "auto" }),
                  },
                ],
              },
            ],
          },
    streamSettings: {
      network: transport,
      security,
      ...(transport === "xhttp"
        ? { xhttpSettings: { path, host, mode, extra } }
        : {}),
      ...(security === "tls"
        ? {
            tlsSettings: {
              serverName: sni,
              fingerprint: fp || "chrome",
              alpn,
              certificates: trust,
            },
          }
        : {}),
      ...(security === "reality"
        ? {
            realitySettings: {
              serverName: sni,
              fingerprint: fp || "chrome",
              publicKey: pbk,
              shortId: sid,
            },
          }
        : {}),
    },
  };
}
const check = (binary: string, args: string[]) => {
  const r = spawnSync(binary, args, { encoding: "utf8", timeout: 15000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
};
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
    "/CN=reality.example.test",
    "-addext",
    "subjectAltName=DNS:reality.example.test",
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
  const pair = generateKeyPairSync("x25519").privateKey.export({
      format: "jwk",
    }),
    cert = await certificate();
  target = createSecureServer({
    ...cert,
    minVersion: "TLSv1.3",
    maxVersion: "TLSv1.3",
    ecdhCurve: "X25519",
    allowHTTP1: true,
  });
  target.on("connection", (s) => {
    tracked(s);
    s.on("error", () => {});
  });
  target.on("session", (s) => s.on("error", () => {}));
  target.on("tlsClientError", () => {});
  target.on("stream", (s) => {
    s.on("error", () => {});
    s.respond({ ":status": 404 });
    s.end("Local Reality handshake target");
  });
  target.listen(0, "127.0.0.1");
  await once(target, "listening");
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
  udpEcho.on("message", (v, p) => udpEcho.send(v, p.port, "127.0.0.1"));
  udpEcho.bind(0, "127.0.0.1");
  await once(udpEcho, "listening");
  const cases: {
    protocol: string;
    security: string;
    network: string;
    mode?: string;
    download?: boolean;
  }[] = [
    ...[
      ["vmess", "none"],
      ["vmess", "tls"],
      ["trojan", "tls"],
      ["trojan", "reality"],
      ["vless", "reality"],
    ]
      .map((values) => values as [string, string])
      .flatMap(([protocol, security]) =>
        ["auto", "packet-up", "stream-up", "stream-one"].map((mode) => ({
          protocol,
          security,
          mode,
          network: "xhttp",
        })),
      ),
    { protocol: "trojan", security: "reality", network: "tcp" },
    ...["vmess", "trojan"].map((protocol) => ({
      protocol,
      security: "tls",
      mode: "packet-up",
      network: "xhttp",
      download: true,
    })),
  ];
  if (process.argv.includes("--smoke")) cases.splice(1);
  if (process.argv.includes("--reality-only"))
    for (let i = cases.length - 1; i >= 0; i--)
      if (required(cases[i]).security !== "reality") cases.splice(i, 1);
  for (const [i, test] of cases.entries()) {
    const port = await freePort(),
      user = randomUUID(),
      name = `${test.protocol} ${test.security} ${test.network} ${test.mode ?? ""}${test.download ? " independent download" : ""}`;
    const extra: import("./protocol-fixtures.ts").RawXhttpExtra = {
      headers: { "X-Xboard": "protocol-test" },
      xPaddingBytes: "128-256",
      scMaxEachPostBytes: "65536-131072",
      scMinPostsIntervalMs: 1,
      xmux: { maxConnections: 2 },
    };
    let front: import("node:net").Server | undefined,
      downloadConnections = 0;
    if (test.download) {
      front = createServer((s) => {
        tracked(s);
        downloadConnections++;
        const other = tracked(createConnection({ host: "127.0.0.1", port }));
        s.on("error", () => other.destroy());
        other.on("error", () => s.destroy());
        s.pipe(other).pipe(s);
      });
      frontends.add(front);
      front.listen(0, "127.0.0.1");
      await once(front, "listening");
      extra.downloadSettings = {
        address: "127.0.0.1",
        port: (front.address() as import("node:net").AddressInfo).port,
        network: "xhttp",
        security: "tls",
        tlsSettings: {
          serverName: "reality.example.test",
          allowInsecure: false,
          alpn: ["h2"],
          fingerprint: "chrome",
        },
        xhttpSettings: {
          path: "/proxy/",
          host: "reality.example.test",
          headers: { "X-Xboard": "download" },
          xPaddingBytes: "128-256",
        },
      };
    }
    const node = {
      id: i + 1,
      name,
      protocol: test.protocol,
      host: "127.0.0.1",
      port,
      tls: {
        enabled: test.security !== "none",
        server_name: "reality.example.test",
        fingerprint: "chrome",
        alpn:
          test.network === "xhttp" && test.security !== "none" ? ["h2"] : [],
        ...(test.security === "reality"
          ? { reality_public_key: required(pair.x), reality_short_id: "1234" }
          : {}),
      },
      transport: {
        kind: test.network,
        ...(test.network === "xhttp"
          ? {
              path: "/proxy/",
              host: "reality.example.test",
              mode: test.mode,
              extra,
            }
          : {}),
      },
    };
    const serverConfig = {
      log: { loglevel: "info" },
      inbounds: [
        {
          listen: "127.0.0.1",
          port,
          protocol: test.protocol,
          settings: {
            clients: [
              test.protocol === "trojan" ? { password: user } : { id: user },
            ],
            ...(test.protocol === "vless" ? { decryption: "none" } : {}),
          },
          streamSettings: {
            network: test.network,
            security: test.security,
            ...(test.network === "xhttp"
              ? {
                  xhttpSettings: {
                    path: "/proxy/",
                    host: "reality.example.test",
                    mode: "auto",
                    extra: {
                      xPaddingBytes: "128-256",
                      scMinPostsIntervalMs: 1,
                    },
                  },
                }
              : {}),
            ...(test.security === "tls"
              ? {
                  tlsSettings: {
                    certificates: [
                      {
                        certificate: cert.cert.trim().split("\n"),
                        key: cert.key.trim().split("\n"),
                      },
                    ],
                    alpn: ["h2"],
                  },
                }
              : {}),
            ...(test.security === "reality"
              ? {
                  realitySettings: {
                    target: `127.0.0.1:${(target.address() as import("node:net").AddressInfo).port}`,
                    serverNames: ["reality.example.test"],
                    privateKey: pair.d,
                    shortIds: ["1234"],
                  },
                }
              : {}),
          },
        },
      ],
      outbounds: [
        {
          protocol: "freedom",
          tag: "direct",
          settings: {
            finalRules: [
              {
                action: "allow",
                ip: ["127.0.0.1/32"],
                port: `${(tcpEcho.address() as import("node:net").AddressInfo).port},${(udpEcho.address() as import("node:net").AddressInfo).port}`,
              },
              { action: "block", delay: 0 },
            ],
          },
        },
        { protocol: "blackhole", tag: "blocked" },
      ],
      routing: {
        rules: [
          { type: "field", ip: ["127.0.0.0/8"], outboundTag: "direct" },
          { type: "field", network: "tcp,udp", outboundTag: "blocked" },
        ],
      },
    };
    const file = join(temporary, `server-${i}.json`);
    await writeFile(file, JSON.stringify(serverConfig));
    check(xray, ["run", "-test", "-config", file]);
    const server = await start(xray, ["run", "-config", file], /started/);
    try {
      const kinds =
        test.protocol === "vless" ||
        (test.protocol === "trojan" && test.network === "tcp")
          ? ["xray", "mihomo"]
          : ["xray"];
      if (!kinds.includes("mihomo"))
        assert.equal(
          render("clash", required(node), user).count,
          0,
          "Mihomo must filter unsupported XHTTP protocol",
        );
      for (const kind of kinds) {
        const socksPort = await freePort(),
          config =
            kind === "xray"
              ? {
                  log: { loglevel: "info" },
                  inbounds: [
                    {
                      listen: "127.0.0.1",
                      port: socksPort,
                      protocol: "socks",
                      settings: { auth: "noauth", udp: true, ip: "127.0.0.1" },
                    },
                  ],
                  outbounds: [outbound(required(node), user, cert.cert)],
                }
              : JSON.parse(render("clash", required(node), user).content);
        if (kind === "mihomo")
          Object.assign(config, {
            "mixed-port": socksPort,
            "bind-address": "127.0.0.1",
            mode: "rule",
            "log-level": "info",
            tls: { "custom-certifactes": [cert.cert] },
          });
        if (kind === "mihomo")
          assert.equal(
            config.proxies[0]["reality-opts"]["support-x25519mlkem768"],
            true,
          );
        const clientFile = join(temporary, `client-${i}-${kind}.json`);
        await writeFile(clientFile, JSON.stringify(config));
        check(
          kind === "xray" ? xray : mihomo,
          kind === "xray"
            ? ["run", "-test", "-config", clientFile]
            : ["-t", "-d", temporary, "-f", clientFile],
        );
        const client = await start(
          kind === "xray" ? xray : mihomo,
          kind === "xray"
            ? ["run", "-config", clientFile]
            : ["-d", temporary, "-f", clientFile],
          kind === "xray" ? /started/ : /Mixed\(http\+socks\) proxy listening/,
        );
        try {
          await waitForSocksListener(socksPort);
          await transfer(
            socksPort,
            (tcpEcho.address() as import("node:net").AddressInfo).port,
            (udpEcho.address() as import("node:net").AddressInfo).port,
            name,
          );
          if (test.download) assert.ok(downloadConnections > 0);
          results.push({ kind, ...test, tcp: true, udp: true });
          console.log(`✓ ${kind}: ${name} real TCP+UDP`);
        } catch (e) {
          throw new Error(
            `${String(e)}\nclient: ${client.fixtureLog()}\nserver: ${server.fixtureLog()}`,
          );
        } finally {
          await stop(client);
        }
      }
      if (
        test.protocol === "vless" &&
        test.security === "reality" &&
        test.mode === "packet-up"
      ) {
        for (const kind of ["xray", "mihomo"]) {
          const bad = structuredClone(node);
          bad.tls.reality_public_key = generateKeyPairSync(
            "x25519",
          ).privateKey.export({ format: "jwk" }).x!;
          const socksPort = await freePort(),
            config =
              kind === "xray"
                ? {
                    log: { loglevel: "info" },
                    inbounds: [
                      {
                        listen: "127.0.0.1",
                        port: socksPort,
                        protocol: "socks",
                        settings: { auth: "noauth" },
                      },
                    ],
                    outbounds: [outbound(required(bad), user, cert.cert)],
                  }
                : JSON.parse(render("clash", required(bad), user).content);
          if (kind === "mihomo")
            Object.assign(config, {
              "mixed-port": socksPort,
              "bind-address": "127.0.0.1",
              mode: "rule",
              "log-level": "info",
            });
          const f = join(temporary, `reject-${kind}.json`);
          await writeFile(f, JSON.stringify(config));
          const client = await start(
            kind === "xray" ? xray : mihomo,
            kind === "xray"
              ? ["run", "-config", f]
              : ["-d", temporary, "-f", f],
            kind === "xray"
              ? /started/
              : /Mixed\(http\+socks\) proxy listening/,
          );
          try {
            await waitForSocksListener(socksPort);
            const deliveredBefore = tcpPayloads;
            await assert.rejects(
              transfer(
                socksPort,
                (tcpEcho.address() as import("node:net").AddressInfo).port,
                (udpEcho.address() as import("node:net").AddressInfo).port,
                "invalid-reality",
                true,
              ),
            );
            assert.equal(
              tcpPayloads,
              deliveredBefore,
              "Incorrect Reality keys must not deliver proxy data",
            );
            assert.match(
              client.fixtureLog(),
              /reality|x509|certificate/i,
              "Refusal must originate from Reality authentication or its certificate fallback",
            );
            results.push({ kind, realityKeyRejected: true });
            console.log(`✓ ${kind}: incorrect Reality public key rejected`);
          } finally {
            await stop(client);
          }
        }
      }
    } finally {
      await stop(server);
      if (front) {
        for (const s of sockets) if ("destroy" in s) s.destroy();
        await new Promise((r) => front.close(r));
        frontends.delete(front);
      }
    }
  }
  if (process.env.VERIFICATION_DIR) {
    await mkdir(process.env.VERIFICATION_DIR, { recursive: true });
    await writeFile(
      join(process.env.VERIFICATION_DIR, "xhttp-protocols-results.json"),
      JSON.stringify(results, null, 2) + "\n",
    );
    const binary = async (path: string, args: string[]) => ({
      version: spawnSync(path, args, { encoding: "utf8" }).stdout.trim(),
      sha256: createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
    });
    await writeFile(
      join(process.env.VERIFICATION_DIR, "xhttp-protocols-environment.json"),
      JSON.stringify(
        {
          xray: await binary(xray, ["version"]),
          mihomo: await binary(mihomo, ["-v"]),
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
    `${results.filter((v) => "tcp" in v && v.tcp).length} XHTTP protocol TCP/UDP loops; ${results.filter((v) => v.realityKeyRejected).length} Reality key refusals; only localhost, temporary users and keys.`,
  );
} finally {
  for (const p of children) await stop(p);
  for (const s of sockets) if ("destroy" in s) s.destroy();
  for (const s of frontends) await new Promise((r) => s.close(r));
  if (target) await new Promise((r) => required(target).close(r));
  if (tcpEcho) await new Promise((r) => tcpEcho.close(r));
  udpEcho?.close();
  await rm(temporary, { recursive: true, force: true });
}
