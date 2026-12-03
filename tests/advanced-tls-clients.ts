import type { FixtureSocket } from "./protocol-fixtures.ts";
import { required } from "./test-types.ts";
import type { NativeListener, ClientDocument } from "./protocol-fixtures.ts";
import type { SubscriptionOutput } from "../packages/contracts/src/index.ts";
import type { ProtocolFixture } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { randomBytes, randomUUID, generateKeyPairSync } from "node:crypto";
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
import * as sharedWasm from "../packages/wasm/generated/xboard_wasm.js";

for (const name of [
  "generate_ech_keypair",
  "validate_ech_keypair",
  "validate_vless_keypair",
  "vless_mlkem_public_key",
] as const)
  assert.equal(
    typeof sharedWasm[name],
    "function",
    "Shared WASM includes pure key functions; access to real secrets stays in the API",
  );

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
const temporary = await mkdtemp(join(tmpdir(), "xboard-advanced-tls-"));
const children = new Set<import("node:child_process").ChildProcess>(),
  sockets = new Set<FixtureSocket>();
let tcpEcho: import("node:net").Server | undefined;
let udpEcho: import("node:dgram").Socket | undefined;
let dnsServer: import("node:dgram").Socket | undefined;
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

async function resumptionRelay(
  serverPort: number,
  echo: import("node:net").Server,
) {
  let holdReply = false;
  const relay = createServer((client) => {
    tracked(client);
    const server = tracked(
      createConnection({ host: "127.0.0.1", port: serverPort }),
    );
    client.on("error", () => server.destroy());
    server.on("error", () => client.destroy());
    client.on("close", () => server.destroy());
    server.on("close", () => client.destroy());
    client.pipe(server);
    if (!holdReply) {
      server.pipe(client);
      return;
    }
    // A full handshake would wait for the server's reply before it could
    // deliver application data. A valid ticket lets those bytes arrive first.
    const onConnection = (destination: import("node:net").Socket) => {
      destination.once("data", () => {
        holdReply = false;
        server.pipe(client);
      });
    };
    echo.once("connection", onConnection);
    client.once("close", () => echo.off("connection", onConnection));
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  return {
    port: (relay.address() as import("node:net").AddressInfo).port,
    async verifyReconnect(transferAgain: () => Promise<void>) {
      holdReply = true;
      await transferAgain();
      assert.equal(
        holdReply,
        false,
        "A fresh connection must deliver early data",
      );
    },
    close: () => new Promise((resolve) => relay.close(resolve)),
  };
}

import {
  initSync as initServer,
  generate_ech_keypair,
  validate_ech_keypair,
  validate_vless_keypair,
  vless_mlkem_public_key,
} from "../packages/wasm/generated/xboard_wasm.js";
initServer({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});

function generated(
  format: string,
  node: ProtocolFixture,
  credential: string,
  template?: unknown,
): ClientDocument {
  const output = JSON.parse(
    generate_subscription(
      JSON.stringify({
        format,
        credential,
        nodes: [node],
        ...(template ? { template } : {}),
      }),
    ),
  );
  assert.equal(output.count, 1, output.warnings.join("; "));
  assert.ok(!output.content.includes("ECH KEYS"));
  return JSON.parse(output.content);
}
function dnsTemplate(format: string, port: number): ClientDocument {
  if (format === "clash")
    return {
      "mixed-port": 7890,
      "allow-lan": false,
      "bind-address": "127.0.0.1",
      dns: {
        enable: true,
        "use-hosts": false,
        "use-system-hosts": false,
        nameserver: [`udp://127.0.0.1:${port}`],
      },
      "proxy-groups": [{ name: "PROXY", type: "select", proxies: ["$nodes"] }],
      rules: ["MATCH,PROXY"],
    };
  return {
    log: { level: "warn" },
    inbounds: [
      {
        type: "mixed",
        tag: "mixed-in",
        listen: "127.0.0.1",
        listen_port: 7890,
      },
    ],
    dns: {
      servers: [
        {
          type: "udp",
          tag: "bootstrap",
          server: "127.0.0.1",
          server_port: port,
        },
      ],
    },
    outbounds: [
      { type: "selector", tag: "PROXY", outbounds: ["$nodes"] },
      { type: "direct", tag: "direct" },
    ],
    route: { final: "PROXY", default_domain_resolver: "bootstrap" },
  };
}

try {
  const publicConfig =
    "AEn+DQBFKwAgACABWIHUGj4u+PIggYXcR5JF0gYk3dCRioBW8uJq9H4mKAAIAAEAAQABAANAEnB1YmxpYy50bHMtZWNoLmRldgAA";
  const capabilityNode: ProtocolFixture = {
    id: 1,
    name: "Capabilities",
    protocol: "vless",
    host: "127.0.0.1",
    port: 12345,
    tls: {
      enabled: true,
      server_name: "inner.example.test",
      ech: { enabled: true, config: publicConfig },
    },
  };
  const render = (
    format: string,
    node: ProtocolFixture,
    template?: unknown,
  ): SubscriptionOutput =>
    JSON.parse(
      generate_subscription(
        JSON.stringify({
          format,
          credential: "550e8400-e29b-41d4-a716-446655440000",
          nodes: [node],
          ...(template ? { template } : {}),
        }),
      ),
    );
  for (const format of [
    "clash",
    "sing_box",
    "base64",
    "surge",
    "quantumult_x",
    "stash",
    "loon",
    "surfboard",
    "shadowrocket",
  ])
    assert.equal(
      render(format, capabilityNode).count,
      ["clash", "sing_box"].includes(format) ? 1 : 0,
    );
  required(required(capabilityNode.tls).ech).config = "";
  for (const format of ["clash", "sing_box"]) {
    assert.equal(render(format, capabilityNode).count, 0);
    assert.equal(
      render(format, capabilityNode, dnsTemplate(format, 5353)).count,
      1,
    );
  }
  const osDependent = dnsTemplate("sing_box", 5353);
  required(osDependent.dns).servers = [{ type: "local", tag: "bootstrap" }];
  assert.equal(render("sing_box", capabilityNode, osDependent).count, 0);
  required(capabilityNode.tls).ech = { enabled: false };
  capabilityNode.encryption =
    "mlkem768x25519plus.native.1rtt.AT6iu3dKdkNUf_MuZCWz_YrdN7pqRjJv2S7_dDBvf1w";
  for (const format of [
    "clash",
    "sing_box",
    "base64",
    "surge",
    "quantumult_x",
    "stash",
    "loon",
    "surfboard",
    "shadowrocket",
  ])
    assert.equal(
      render(format, capabilityNode).count,
      ["clash", "base64"].includes(format) ? 1 : 0,
    );
  console.log(
    "✓ final WASM capability matrix, explicit network DNS resolver requirement and absence of server key exports in browser",
  );
  if (!process.argv.includes("--capabilities-only")) {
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
        "/CN=inner.example.test",
        "-addext",
        "subjectAltName=DNS:inner.example.test,DNS:public.example.test",
        "-keyout",
        key,
        "-out",
        certificate,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.equal(cert.status, 0, cert.stderr);
    const certificatePEM = await readFile(certificate, "utf8");
    const ech = JSON.parse(
      generate_ech_keypair("public.example.test", randomBytes(32), 17),
    );
    validate_ech_keypair(ech.config, ech.key);
    const rawECH = Buffer.from(
      ech.config.replace(/-----[^\n]+-----/g, "").replace(/\s/g, ""),
      "base64",
    );
    const dnsQueries: { name: string; type: number }[] = [];
    dnsServer = createSocket("udp4");
    dnsServer.on("message", (data, sender) => {
      assert.equal(sender.address, "127.0.0.1");
      if (data.length < 17 || data.readUInt16BE(4) !== 1) return;
      let offset = 12;
      const labels = [];
      while (data[offset]) {
        const len = data[offset++];
        if (required(len) > 63 || offset + required(len) >= data.length) return;
        labels.push(data.subarray(offset, offset + required(len)).toString());
        offset += required(len);
      }
      offset++;
      if (offset + 4 > data.length) return;
      const name = labels.join("."),
        type = data.readUInt16BE(offset);
      offset += 4;
      dnsQueries.push({ name, type });
      const response = Buffer.from(data.subarray(0, offset));
      response.writeUInt16BE(0x8180, 2);
      response.writeUInt16BE(0, 6);
      response.writeUInt16BE(0, 8);
      response.writeUInt16BE(0, 10);
      const records = [];
      if (type === 65 && name === "ech.example.test") {
        const rdata = Buffer.concat([
          Buffer.from([0, 1, 0, 0, 5]),
          Buffer.from([rawECH.length >>> 8, rawECH.length & 255]),
          rawECH,
        ]);
        const header = Buffer.from([
          0xc0, 0x0c, 0, 65, 0, 1, 0, 0, 0, 60, 0, 0,
        ]);
        header.writeUInt16BE(rdata.length, 10);
        records.push(header, rdata);
        response.writeUInt16BE(1, 6);
      }
      required(dnsServer).send(
        Buffer.concat([response, ...records]),
        sender.port,
        "127.0.0.1",
      );
    });
    dnsServer.bind(0, "127.0.0.1");
    await once(dnsServer, "listening");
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

    const cases: {
      name: string;
      protocol: string;
      ech?: boolean;
      appearance?: string;
      rtt?: string;
      fingerprint?: string;
      dns?: boolean;
      rejection?: boolean;
      keyCount?: number;
      clientPadding?: string[];
      serverPadding?: string[];
      algorithms?: string[];
      wrongOrder?: boolean;
      formats?: string[];
    }[] = [
      ...["vmess", "vless", "trojan", "anytls"].map((protocol) => ({
        name: `ECH static ${protocol}`,
        protocol,
        ech: true,
      })),
      ...["hysteria2", "tuic", "http"].flatMap((protocol) =>
        [false, true].map((rejection) => ({
          name: `ECH ${rejection ? "refusal" : "static"} ${protocol}`,
          protocol,
          ech: true,
          rejection,
          formats:
            protocol === "hysteria2" ? ["sing_box", "clash"] : ["sing_box"],
        })),
      ),
      {
        name: "ECH uTLS chrome",
        protocol: "vless",
        ech: true,
        fingerprint: "chrome",
      },
      { name: "ECH DNS HTTPS query", protocol: "vless", ech: true, dns: true },
      {
        name: "ECH refusal without server support",
        protocol: "vless",
        ech: true,
        rejection: true,
      },
      ...["native", "xorpub", "random"].flatMap((appearance) =>
        ["0rtt", "1rtt"].map((rtt) => ({
          name: `VLESS Encryption ${appearance} ${rtt}`,
          protocol: "vless",
          appearance,
          rtt,
        })),
      ),
      {
        name: "VLESS two X25519 keys, client padding",
        protocol: "vless",
        appearance: "native",
        rtt: "0rtt",
        keyCount: 2,
        clientPadding: ["100-35-35", "100-1-2", "100-10-15"],
      },
      {
        name: "VLESS three X25519 keys, server padding",
        protocol: "vless",
        appearance: "xorpub",
        rtt: "1rtt",
        keyCount: 3,
        serverPadding: ["100-67-75", "100-1-2"],
      },
      {
        name: "VLESS eight X25519 keys, independent padding",
        protocol: "vless",
        appearance: "random",
        rtt: "0rtt",
        keyCount: 8,
        clientPadding: Array.from({ length: 16 }, (_, i) =>
          i % 2 === 0 ? "100-40-40" : "100-1-1",
        ),
        serverPadding: ["100-80-120", "100-2-2", "100-16-24"],
      },
      {
        name: "VLESS Encryption and ECH",
        protocol: "vless",
        appearance: "native",
        rtt: "1rtt",
        ech: true,
      },
      {
        name: "VLESS ML-KEM-768",
        protocol: "vless",
        appearance: "native",
        rtt: "0rtt",
        algorithms: ["mlkem768"],
      },
      {
        name: "VLESS X25519 / ML-KEM-768 / X25519 with padding",
        protocol: "vless",
        appearance: "random",
        rtt: "0rtt",
        algorithms: ["x25519", "mlkem768", "x25519"],
        clientPadding: ["100-35-35", "100-1-2", "100-20-48"],
        serverPadding: ["100-40-60"],
      },
      {
        name: "VLESS mismatched X25519 / ML-KEM-768 order",
        protocol: "vless",
        appearance: "native",
        rtt: "1rtt",
        algorithms: ["x25519", "mlkem768"],
        wrongOrder: true,
      },
    ];
    let completed = 0,
      rejected = 0;
    for (const [index, test] of cases.entries()) {
      const credential = randomUUID(),
        serverPort = await freePort(
          ["hysteria2", "tuic"].includes(test.protocol),
        );
      let encryption = "none",
        decryption: string | undefined,
        correctedEncryption: string | undefined;
      if (test.appearance) {
        const algorithms =
          test.algorithms ?? Array<string>(test.keyCount ?? 1).fill("x25519");
        const pairs = algorithms.map((algorithm: string) => {
          if (algorithm === "mlkem768") {
            const seed = randomBytes(64);
            return {
              publicKey: vless_mlkem_public_key(seed),
              privateKey: seed.toString("base64url"),
            };
          }
          const { publicKey, privateKey } = generateKeyPairSync("x25519");
          return {
            publicKey: publicKey.export({ format: "jwk" }).x,
            privateKey: privateKey.export({ format: "jwk" }).d,
          };
        });
        const method = `mlkem768x25519plus.${test.appearance}`;
        encryption = [
          method,
          test.rtt,
          ...(test.clientPadding ?? []),
          ...pairs.map(({ publicKey }) => publicKey),
        ].join(".");
        decryption = [
          method,
          "600s",
          ...(test.serverPadding ?? []),
          ...(test.wrongOrder ? pairs.toReversed() : pairs).map(
            ({ privateKey }) => privateKey,
          ),
        ].join(".");
        if (test.wrongOrder) {
          const invalidDecryption = decryption;
          assert.throws(() =>
            validate_vless_keypair(encryption, invalidDecryption),
          );
          correctedEncryption = [
            method,
            test.rtt,
            ...pairs.toReversed().map(({ publicKey }) => publicKey),
          ].join(".");
          validate_vless_keypair(correctedEncryption, decryption);
        } else validate_vless_keypair(encryption, decryption);
      }
      const node = {
        id: index + 1,
        name: test.name,
        protocol: test.protocol,
        host: "127.0.0.1",
        port: serverPort,
        encryption,
        tls: {
          enabled: !!test.ech,
          server_name: "inner.example.test",
          insecure: false,
          fingerprint: test.fingerprint ?? "",
          ...(test.ech
            ? {
                ech: {
                  enabled: true,
                  config: test.dns ? "" : ech.config,
                  query_server_name: test.dns ? "ech.example.test" : "",
                },
              }
            : {}),
        },
      };
      const listener: NativeListener = {
        type: test.protocol,
        listen: "127.0.0.1",
        listen_port: serverPort,
        users: [
          ["vmess", "vless"].includes(test.protocol)
            ? { name: "fixture", uuid: credential }
            : { name: "fixture", password: credential },
        ],
        tls: {
          enabled: true,
          server_name: "inner.example.test",
          certificate_path: certificate,
          key_path: key,
          ech: { enabled: true, key: [ech.key] },
        },
      };
      if (test.protocol === "tuic") {
        listener.users = [
          { name: "fixture", uuid: credential, password: credential },
        ];
        required(listener.tls).alpn = ["h3"];
      }
      if (test.protocol === "http")
        listener.users = [{ username: credential, password: credential }];
      if (test.rejection) delete required(listener.tls).ech;
      const serverConfig = test.appearance
        ? {
            "mixed-port": 0,
            "allow-lan": false,
            "bind-address": "127.0.0.1",
            "log-level": "debug",
            "find-process-mode": "off",
            dns: { enable: false },
            listeners: [
              {
                name: "advanced-local",
                type: "vless",
                listen: "127.0.0.1",
                port: serverPort,
                users: [{ username: "fixture", uuid: credential }],
                decryption,
                "allow-insecure": !test.ech,
                ...(test.ech
                  ? {
                      certificate: certificatePEM,
                      "private-key": await readFile(key, "utf8"),
                      "ech-key": ech.key,
                    }
                  : {}),
              },
            ],
            rules: ["IP-CIDR,127.0.0.0/8,DIRECT,no-resolve", "MATCH,REJECT"],
          }
        : {
            log: { level: "info" },
            inbounds: [listener],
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
      const serverFile = join(temporary, `server-${index}.json`),
        serverWork = join(temporary, `server-work-${index}`);
      await mkdir(serverWork, { mode: 0o700 });
      await writeFile(serverFile, JSON.stringify(serverConfig), {
        mode: 0o600,
      });
      const server = await start(
        test.appearance ? mihomo : sing,
        test.appearance
          ? ["-d", serverWork, "-f", serverFile]
          : ["run", "-c", serverFile],
        test.appearance
          ? /Vless\[advanced-local\] proxy listening at/
          : /sing-box started/,
      );
      let relay;
      try {
        if (test.rtt === "0rtt") {
          relay = await resumptionRelay(serverPort, tcpEcho);
          node.port = relay.port;
        }
        for (const format of test.formats ??
          (test.appearance ? ["clash"] : ["sing_box", "clash"])) {
          const clientPort = await freePort(),
            controllerPort = format === "clash" ? await freePort() : null,
            secret = randomBytes(24).toString("hex");
          const beforeQueries = dnsQueries.length;
          const config = generated(
            format,
            node,
            credential,
            test.dns
              ? dnsTemplate(
                  format,
                  (dnsServer.address() as import("node:net").AddressInfo).port,
                )
              : undefined,
          );
          if (format === "sing_box") {
            required(required(config.inbounds)[0]).listen_port = clientPort;
            required(config.log).level = "info";
            required(
              required(
                required(config.outbounds).find(
                  (o) => o.type === test.protocol,
                ),
              ).tls,
            ).certificate = [certificatePEM];
          } else {
            if (test.appearance)
              assert.equal(
                required(required(config.proxies)[0]).encryption,
                encryption,
              );
            if (test.wrongOrder) {
              const ordered = {
                ...required(required(config.proxies)[0]),
                name: test.name + " ordered",
                encryption: correctedEncryption,
              };
              required(config.proxies).push(ordered);
              required(
                required(config["proxy-groups"]).find(
                  (group) => group.name === "PROXY",
                ),
              ).proxies.push(ordered.name);
            }
            Object.assign(config, {
              "mixed-port": clientPort,
              "allow-lan": false,
              "bind-address": "127.0.0.1",
              "log-level": "debug",
              "find-process-mode": "off",
              "external-controller": `127.0.0.1:${controllerPort}`,
              secret,
            });
            if (!test.dns) config.dns = { enable: false };
            if (test.ech)
              config.tls = { "custom-certifactes": [certificatePEM] };
          }
          const clientFile = join(temporary, `client-${index}-${format}.json`),
            work = join(temporary, `client-work-${index}-${format}`);
          await mkdir(work, { mode: 0o700 });
          await writeFile(clientFile, JSON.stringify(config), { mode: 0o600 });
          const check: ReturnType<typeof spawnSync> = spawnSync(
            format === "clash" ? mihomo : sing,
            format === "clash"
              ? ["-t", "-d", work, "-f", clientFile]
              : ["check", "-c", clientFile],
            { encoding: "utf8", timeout: 20000 },
          );
          assert.equal(
            check.status,
            0,
            `${test.name} ${format} config: ${check.stdout} ${check.stderr}`,
          );
          const client = await start(
            format === "clash" ? mihomo : sing,
            format === "clash"
              ? ["-d", work, "-f", clientFile]
              : ["run", "-c", clientFile],
            format === "clash"
              ? /Start initial compatible provider PROXY/
              : /sing-box started/,
          );
          try {
            if (format === "clash") {
              let ready = false;
              for (let i = 0; i < 100; i++) {
                const r = await fetch(
                  `http://127.0.0.1:${controllerPort}/proxies/PROXY`,
                  {
                    headers: { authorization: "Bearer " + secret },
                    signal: AbortSignal.timeout(1000),
                  },
                );
                const v =
                  (await r.json()) as import("./protocol-fixtures.ts").ProxyStatus;
                if (
                  r.ok &&
                  v.now === required(required(config.proxies)[0]).name
                ) {
                  ready = true;
                  break;
                }
                await delay(25);
              }
              assert.ok(ready, "Generated proxy must be selected");
            }
            await waitForSocksListener(clientPort);
            if (test.rejection || test.wrongOrder) {
              let reachedEcho = false;
              const onConnection = () => {
                reachedEcho = true;
              };
              tcpEcho.on("connection", onConnection);
              try {
                await assert.rejects(
                  transfer(
                    clientPort,
                    (tcpEcho.address() as import("node:net").AddressInfo).port,
                    (udpEcho.address() as import("node:net").AddressInfo).port,
                    test.name,
                  ),
                );
              } finally {
                tcpEcho.off("connection", onConnection);
              }
              assert.equal(reachedEcho, false, test.name);
              if (test.wrongOrder) {
                // Change only the public-key order and reach the same running peer.
                const selected = await fetch(
                  `http://127.0.0.1:${controllerPort}/proxies/PROXY`,
                  {
                    method: "PUT",
                    headers: {
                      authorization: "Bearer " + secret,
                      "content-type": "application/json",
                    },
                    body: JSON.stringify({
                      name: required(required(config.proxies)[1]).name,
                    }),
                    signal: AbortSignal.timeout(2000),
                  },
                );
                assert.equal(selected.status, 204);
                await transfer(
                  clientPort,
                  (tcpEcho.address() as import("node:net").AddressInfo).port,
                  (udpEcho.address() as import("node:net").AddressInfo).port,
                  test.name + " ordered",
                );
              } else {
                assert.match(
                  client.fixtureLog(),
                  /(?:ECH|encrypted client hello)/i,
                );
              }
              rejected++;
              console.log(
                `✓ ${format}: ${test.name}, TCP echo destination was not reached`,
              );
              continue;
            }
            await transfer(
              clientPort,
              (tcpEcho.address() as import("node:net").AddressInfo).port,
              (udpEcho.address() as import("node:net").AddressInfo).port,
              test.name,
              test.protocol === "http",
            );
            if (relay)
              await relay.verifyReconnect(() =>
                transfer(
                  clientPort,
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
                  test.name + " repeat",
                ),
              );
            if (test.dns)
              assert.ok(
                dnsQueries
                  .slice(beforeQueries)
                  .some((q) => q.name === "ech.example.test" && q.type === 65),
                "Must resolve explicit ECH HTTPS RR on local DNS",
              );
            completed++;
            console.log(
              `✓ ${format}: ${test.name}, real ${test.protocol === "http" ? "TCP CONNECT" : "TCP + UDP"}${test.rtt === "0rtt" ? " and 0-RTT reconnect" : ""}`,
            );
          } catch (error) {
            throw new Error(
              `${test.name} ${format}: ${String(error)}\nclient:${client.fixtureLog()}\nserver:${server.fixtureLog()}`,
              { cause: error },
            );
          } finally {
            await stop(client);
          }
        }
      } finally {
        await stop(server);
        if (relay) await relay.close();
      }
    }
    console.log(
      `${completed} advanced TLS loopback and ${rejected} rejection checks passed; only 127.0.0.1, ephemeral credentials and explicitly trusted local certificates.`,
    );
  }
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
  if (dnsServer)
    await new Promise<void>((resolve) => required(dnsServer).close(resolve));
  await rm(temporary, { recursive: true, force: true });
}
