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
import { waitForSocksListener } from "./native-client-helpers.mjs";
import {
  initSync,
  generate_subscription,
} from "../packages/wasm/generated/browser/xboard_wasm.js";
const mihomo = process.env.MIHOMO_BIN,
  sing = process.env.SING_BOX_BIN;
assert.ok(
  mihomo && sing,
  "Set MIHOMO_BIN and SING_BOX_BIN to official binaries",
);
const wasmPath = new URL(
  "../packages/wasm/generated/browser/xboard_wasm_bg.wasm",
  import.meta.url,
);
initSync({ module: await readFile(wasmPath) });
const temporary = await mkdtemp(join(tmpdir(), "xboard-proxy-protocols-")),
  children = new Set(),
  sockets = new Set(),
  results = [];
let tcpEcho,
  udpEcho,
  tcpPayloads = 0,
  udpPayloads = 0;
function tracked(socket) {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  return socket;
}
async function freePort(udp = false) {
  if (udp) {
    const socket = createSocket("udp4");
    socket.bind(0, "127.0.0.1");
    await once(socket, "listening");
    const port = socket.address().port;
    await new Promise((resolve) => socket.close(resolve));
    return port;
  }
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
async function stop(process) {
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
async function start(binary, args, ready) {
  const process = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
  children.add(process);
  let log = "";
  process.fixtureLog = () => log;
  for (const stream of [process.stdout, process.stderr])
    stream.on("data", (v) => {
      log = (log + v).slice(-12000);
    });
  for (let i = 0; i < 200; i++) {
    if (process.exitCode !== null)
      throw new Error(`Local proxy exited: ${log}`);
    if (ready.test(log)) return process;
    await delay(25);
  }
  throw new Error(`Local proxy did not become ready: ${log}`);
}
function reader(socket) {
  let buffered = Buffer.alloc(0),
    failure,
    wake;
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
  return async function read(length) {
    const deadline = Date.now() + 8000;
    while (buffered.length < length) {
      if (failure) throw failure;
      if (Date.now() >= deadline)
        throw new Error("Local SOCKS/echo read timeout");
      await Promise.race([
        new Promise((resolve) => {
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
function ipv4Port(port) {
  const header = Buffer.from([1, 127, 0, 0, 1, 0, 0]);
  header.writeUInt16BE(port, 5);
  return header;
}
async function socks(port, command, destination) {
  const socket = tracked(createConnection({ host: "127.0.0.1", port }));
  const read = reader(socket);
  await once(socket, "connect");
  socket.write(Buffer.from([5, 1, 0]));
  assert.deepEqual(
    await read(2).catch((e) => {
      throw new Error("SOCKS greeting: " + e.message);
    }),
    Buffer.from([5, 0]),
  );
  socket.write(
    Buffer.concat([Buffer.from([5, command, 0]), ipv4Port(destination)]),
  );
  const header = await read(4).catch((e) => {
    throw new Error("SOCKS command " + command + ": " + e.message);
  });
  assert.equal(header[0], 5);
  assert.equal(header[1], 0, "SOCKS connect/UDP associate failed");
  let address;
  if (header[3] === 1) address = await read(4);
  else if (header[3] === 4) address = await read(16);
  else if (header[3] === 3) address = await read((await read(1))[0]);
  else throw new Error("Invalid SOCKS address");
  void address;
  return { socket, read, port: (await read(2)).readUInt16BE(0) };
}
async function transfer(clientPort, tcpPort, udpPort, name, tcpOnly = false) {
  const connection = await socks(clientPort, 1, tcpPort);
  try {
    const payload = Buffer.concat([
      Buffer.from("xboard-tcp:" + name + ":"),
      randomBytes(98304),
    ]);
    connection.socket.write(payload);
    assert.deepEqual(await connection.read(payload.length).catch(e=>{throw new Error(`TCP echo payload: ${e.message}`);}), payload);
  } finally {
    connection.socket.destroy();
  }
  if (tcpOnly) return;
  const udp = tracked(createSocket("udp4"));
  udp.bind(0, "127.0.0.1");
  await once(udp, "listening");
  let association;
  try {
    association = await socks(clientPort, 3, udp.address().port);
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

function render(format, node, credential) {
  return JSON.parse(
    generate_subscription(
      JSON.stringify({ format, credential, nodes: [node] }),
    ),
  );
}
function check(bin, args) {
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
const fullPattern = Buffer.from([
  8, 42, 16, 1, 26, 4, 8, 1, 16, 1, 34, 8, 8, 2, 16, 1, 24, 6, 32, 8, 42, 5, 8,
  64, 16, 255, 1, 50, 4, 8, 3, 16, 48,
]).toString("base64");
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
    udpEcho.send(v, p.port, "127.0.0.1");
  });
  udpEcho.bind(0, "127.0.0.1");
  await once(udpEcho, "listening");
  const cases = [
    { protocol: "socks", tls: false },
    { protocol: "socks", tls: true },
    { protocol: "http", tls: false },
    { protocol: "http", tls: true },
    ...["TCP", "UDP"].flatMap((transport) =>
      ["", fullPattern].map((traffic_pattern) => ({
        protocol: "mieru",
        transport,
        traffic_pattern,
        tls: false,
      })),
    ),
  ];
  if (process.argv.includes("--smoke")) cases.splice(1);
  for (const [i, test] of cases.entries()) {
    const user = randomUUID(),
      port = await freePort(test.transport === "UDP"),
      name = `${test.protocol} ${test.tls ? "TLS" : "native"} ${test.transport ?? ""} ${test.traffic_pattern ? "full-pattern" : "default"}`;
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
      mieru: {
        transport: test.transport ?? "TCP",
        traffic_pattern: test.traffic_pattern ?? "",
      },
    };
    const listener = {
      name: "fixture",
      type: test.protocol,
      listen: "127.0.0.1",
      port,
      ...(test.protocol === "mieru"
        ? {
            transport: test.transport,
            users: { [user]: user },
            ...(test.traffic_pattern
              ? { "traffic-pattern": test.traffic_pattern }
              : {}),
          }
        : {
            users: [{ username: user, password: user }],
            ...(test.protocol === "socks" ? { udp: true } : {}),
            ...(test.tls
              ? { certificate: cert.cert, "private-key": cert.key }
              : {}),
          }),
    };
    const serverConfig = {
      "log-level": "debug",
      listeners: [listener],
      rules: [
        `AND,((DST-PORT,${tcpEcho.address().port}),(IP-CIDR,127.0.0.1/32)),DIRECT`,
        `AND,((DST-PORT,${udpEcho.address().port}),(IP-CIDR,127.0.0.1/32)),DIRECT`,
        "MATCH,REJECT",
      ],
    };
    const sf = join(temporary, `server-${i}.json`);
    const serverWork = join(temporary, `server-work-${i}`);
    await mkdir(serverWork, {mode:0o700});
    await writeFile(sf, JSON.stringify(serverConfig));
    check(mihomo, ["-t", "-d", serverWork, "-f", sf]);
    const server = await start(
      mihomo,
      ["-d", serverWork, "-f", sf],
      /proxy listening at/,
    );
    try {
      const kinds =
        test.protocol === "mieru" || (test.protocol === "socks" && test.tls)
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
              : config.outbounds.find((p) => p.type === test.protocol);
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
          if (test.protocol === "mieru") {
            assert.equal(outbound.transport, test.transport);
            assert.equal(
              outbound["traffic-pattern"] ?? "",
              test.traffic_pattern,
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
        async function run(config, socksPort, label, action) {
          const cf = join(temporary, `client-${i}-${kind}-${label}.json`);
          const work = join(temporary, `client-work-${i}-${kind}-${label}`);
          await mkdir(work, {mode:0o700});
          await writeFile(cf, JSON.stringify(config));
          check(
            kind === "mihomo" ? mihomo : sing,
            kind === "mihomo"
              ? ["-t", "-d", work, "-f", cf]
              : ["check", "-c", cf],
          );
          const client = await start(
            kind === "mihomo" ? mihomo : sing,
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
                const response = await fetch(`http://${config["external-controller"]}/proxies/PROXY`, {headers:{authorization:`Bearer ${config.secret}`},signal:AbortSignal.timeout(1000)});
                const state = await response.json();
                if(response.ok && state.now === config.proxies[0].name && state.all?.includes(state.now)) {ready=true;break;}
                await delay(25);
              }
              assert.ok(ready,"Mihomo generated proxy group must be active before transfer");
            }
            await action(client);
          } catch (e) {
            await delay(100);
            throw new Error(
              `${name}/${kind}/${label}: ${e.message}\nclient: ${client.fixtureLog()}\nserver: ${server.fixtureLog()}`,
            );
          } finally {
            await stop(client);
          }
        }
        const positive = await clientConfig();
        await run(positive.config, positive.socksPort, "positive", async () => {
          await transfer(
            positive.socksPort,
            tcpEcho.address().port,
            udpEcho.address().port,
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
        // Check one default Mieru instance per underlying transport; custom padding
        // has no bearing on username/password authentication.
        if (!test.traffic_pattern) {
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
                  tcpEcho.address().port,
                  udpEcho.address().port,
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
                  tcpEcho.address().port,
                  udpEcho.address().port,
                  "wrong-certificate",
                  true,
                ),
              );
              assert.equal(tcpPayloads, before);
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
      join(dir, "proxy-protocols-results.json"),
      JSON.stringify(results, null, 2) + "\n",
    );
    const hash = async (p) =>
      createHash("sha256")
        .update(await readFile(p))
        .digest("hex");
    const binaries = {};
    for (const [kind, path, args] of [
      ["mihomo", mihomo, ["-v"]],
      ["sing_box", sing, ["version"]],
    ])
      binaries[kind] = {
        version: spawnSync(path, args, { encoding: "utf8" }).stdout.trim(),
        sha256: await hash(path),
      };
    await writeFile(
      join(dir, "proxy-protocols-environment.json"),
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
  for (const s of sockets) s.destroy?.();
  if (tcpEcho) await new Promise((r) => tcpEcho.close(r));
  udpEcho?.close();
  await rm(temporary, { recursive: true, force: true });
}
