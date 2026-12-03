import type { FixtureSocket } from "./protocol-fixtures.ts";
import { required } from "./test-types.ts";
import type { SubscriptionOutput } from "../packages/contracts/src/index.ts";
import type { ProtocolFixture } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { createServer, createConnection } from "node:net";
import {
  createServer as createHTTPServer,
  request as httpRequest,
} from "node:http";
import { createSecureServer as createH2Server } from "node:http2";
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
assert.ok(
  xray && mihomo,
  "Set XRAY_BIN and MIHOMO_BIN to installed official binaries.",
);
initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const temporary = await mkdtemp(join(tmpdir(), "xboard-xhttp-advanced-"));
const children = new Set<import("node:child_process").ChildProcess>(),
  sockets = new Set<FixtureSocket>(),
  frontends = new Set<Frontend>();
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
function nativeProxy(node: ProtocolFixture, credential: string) {
  const output = render("clash", node, credential);
  assert.equal(output.count, 1, output.warnings.join("; "));
  return JSON.parse(output.content).proxies[0];
}
function xrayOutbound(
  node: ProtocolFixture,
  credential: string,
  certificates: string[],
) {
  const output = render("base64", node, credential);
  assert.equal(output.count, 1, output.warnings.join("; "));
  const uri = new URL(Buffer.from(output.content, "base64").toString());
  const extra = JSON.parse(uri.searchParams.get("extra") ?? "{}");
  assert.equal(uri.searchParams.get("type"), "xhttp");
  assert.equal(uri.username, credential);
  const trust = certificates.map((certificate) => ({
    certificate: certificate.trim().split("\n"),
    usage: "verify",
  }));
  if (extra.downloadSettings?.security === "tls")
    extra.downloadSettings.tlsSettings.certificates = trust;
  return {
    protocol: "vless",
    tag: "proxy",
    settings: {
      vnext: [
        {
          address: uri.hostname,
          port: Number(uri.port),
          users: [
            {
              id: uri.username,
              encryption: uri.searchParams.get("encryption") ?? "none",
            },
          ],
        },
      ],
    },
    streamSettings: {
      network: "xhttp",
      security: uri.searchParams.get("security") ?? "none",
      xhttpSettings: {
        path: uri.searchParams.get("path"),
        host: uri.searchParams.get("host"),
        mode: uri.searchParams.get("mode"),
        extra,
      },
      ...(required(node.tls).enabled
        ? {
            tlsSettings: {
              serverName: uri.searchParams.get("sni"),
              allowInsecure: required(node.tls).insecure,
              alpn: uri.searchParams.get("alpn")?.split(",") ?? [],
              fingerprint: uri.searchParams.get("fp") ?? "",
              certificates: trust,
            },
          }
        : {}),
    },
  };
}

async function certificate(name: string) {
  const key = join(temporary, `${name}.key.pem`),
    cert = join(temporary, `${name}.cert.pem`);
  const result = spawnSync(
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
      `/CN=${name}.example.test`,
      "-addext",
      `subjectAltName=DNS:${name}.example.test`,
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.status, 0, result.stderr);
  return {
    key: await readFile(key, "utf8"),
    cert: await readFile(cert, "utf8"),
  };
}

// Independent URLs must reach the same Xray session table. A local reverse
// proxy models this deployment and records actual HTTP headers before forwarding.
async function frontend(
  backendPort: number,
  path: string,
  tls: { key: string; cert: string } | null | undefined,
  records: HttpRecord[],
) {
  const server = Object.assign(
    tls ? createH2Server({ ...tls, allowHTTP1: true }) : createHTTPServer(),
    { tlsFailures: [] as string[] },
  );
  frontends.add(server);
  server.on("connection", (socket) => {
    tracked(socket);
    socket.on("error", () => {});
  });
  server.on("session", (session) => {
    session.on("error", () => {});
  });
  server.on("tlsClientError", (error) =>
    server.tlsFailures.push(String(error)),
  );
  server.on(
    "request",
    (
      req:
        | import("node:http").IncomingMessage
        | import("node:http2").Http2ServerRequest,
      res:
        | import("node:http").ServerResponse
        | import("node:http2").Http2ServerResponse,
    ) => {
      req.on("error", () => {});
      res.on("error", () => {});
      if (!req.url?.startsWith(path)) {
        res.writeHead(404);
        res.end();
        return;
      }
      const record = {
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
        servername:
          (req.socket as typeof req.socket & { servername?: string })
            .servername || "",
        encrypted: !!(req.socket as Partial<import("node:tls").TLSSocket>)
          .encrypted,
        version: req.httpVersion,
        bodyBytes: 0,
      };
      records.push(record);
      req.on("data", (data: Buffer) => {
        record.bodyBytes += data.length;
      });
      const headers = Object.fromEntries(
        Object.entries(req.headers).filter(
          ([key]) =>
            !key.startsWith(":") &&
            ![
              "connection",
              "keep-alive",
              "transfer-encoding",
              "te",
              "upgrade",
            ].includes(key),
        ),
      );
      headers.host = "backend.example.test";
      const upstream = httpRequest(
        {
          hostname: "127.0.0.1",
          port: backendPort,
          method: req.method,
          path: "/backend/" + req.url.slice(path.length),
          headers,
          agent: false,
        },
        (reply) => {
          const outgoing = Object.fromEntries(
            Object.entries(reply.headers).filter(
              ([key]) =>
                ![
                  "connection",
                  "keep-alive",
                  "transfer-encoding",
                  "upgrade",
                ].includes(key),
            ),
          );
          res.writeHead(required(reply.statusCode), outgoing);
          if ("flushHeaders" in res) res.flushHeaders();
          reply.pipe(res);
          reply.on("error", () => res.destroy());
        },
      );
      upstream.on("error", () => res.destroy());
      req.on("aborted", () => upstream.destroy());
      res.on("close", () => upstream.destroy());
      req.pipe(upstream);
    },
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}

async function closeFrontend(server: Frontend | undefined) {
  if (!server) return;
  if ("closeAllConnections" in server) server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  frontends.delete(server);
}

const results = [];
try {
  const fixture = {
    id: 1,
    name: "XHTTP capabilities",
    protocol: "vless",
    host: "127.0.0.1",
    port: 12345,
    transport: {
      kind: "xhttp",
      path: "/upload/",
      extra: { headers: { "X-Public": "value" } } as XhttpFixtureExtra,
    },
  };
  const credential = randomUUID();
  for (const format of [
    "clash",
    "base64",
    "sing_box",
    "surge",
    "quantumult_x",
    "stash",
    "loon",
    "surfboard",
    "shadowrocket",
  ])
    assert.equal(
      render(format, fixture, credential).count,
      ["clash", "base64"].includes(format) ? 1 : 0,
    );
  for (const setting of [
    { xPaddingBytes: "32-64" },
    { noGRPCHeader: true },
    { path: "/download/?token=a%26b" },
  ]) {
    const test = structuredClone(fixture);
    test.transport.extra.downloadSettings = {
      address: "127.0.0.1",
      port: 54321,
      network: "xhttp",
      security: "none",
      xhttpSettings: { path: "/download/", ...setting },
    };
    assert.equal(render("clash", test, credential).count, 0);
    const output = render("base64", test, credential);
    const uri = new URL(Buffer.from(output.content, "base64").toString());
    const download = JSON.parse(
      required(uri.searchParams.get("extra")),
    ).downloadSettings;
    for (const [key, value] of Object.entries(setting))
      assert.equal(download.xhttpSettings[key], value);
  }
  console.log(
    "✓ final WASM XHTTP format matrix and independent-download capability filtering",
  );
  const invalidDownload = structuredClone(fixture);
  invalidDownload.transport.extra.downloadSettings = {
    address: "download.example.test",
    port: 443,
    network: "xhttp",
    security: "tls",
    tlsSettings: {
      serverName: "download.example.test",
      allowInsecure: true,
      alpn: ["h2"],
      fingerprint: "chrome",
    },
    xhttpSettings: { path: "/download/" },
  };
  assert.throws(() => render("base64", invalidDownload, credential));
  required(
    required(invalidDownload.transport.extra.downloadSettings).tlsSettings,
  ).allowInsecure = false;
  invalidDownload.transport.extra.downloadSettings!.tlsSettings!.alpn = [
    "http/1.1",
  ];
  assert.throws(() => render("base64", invalidDownload, credential));
  console.log(
    "✓ download TLS certificate verification and HTTP/1.1 fingerprint constraints reject unsupported combinations",
  );
  if (!process.argv.includes("--capabilities-only")) {
    const uploadCertificate = await certificate("upload"),
      downloadCertificate = await certificate("download");
    const certificates = [uploadCertificate.cert, downloadCertificate.cert];
    tcpEcho = createServer((socket) => {
      tracked(socket);
      socket.on("data", (data) => socket.write(data));
    });
    tcpEcho.listen(0, "127.0.0.1");
    await once(tcpEcho, "listening");
    udpEcho = createSocket("udp4");
    udpEcho.on("message", (data, peer) => {
      assert.equal(peer.address, "127.0.0.1");
      required(udpEcho).send(data, peer.port, peer.address);
    });
    udpEcho.bind(0, "127.0.0.1");
    await once(udpEcho, "listening");
    const cases: {
      name: string;
      mode: string;
      custom?: boolean;
      download?: string;
      defaults?: boolean;
      downloadFingerprint?: string;
      mismatch?: boolean;
      query?: boolean;
      xrayOnly?: boolean;
      rejection?: boolean;
    }[] = (
      [
        ...["auto", "packet-up", "stream-up", "stream-one"].map((mode) => ({
          name: `${mode} headers padding limits xmux`,
          mode,
          custom: true,
        })),
        {
          name: "independent plain download",
          mode: "packet-up",
          download: "none",
          custom: true,
        },
        {
          name: "independent TLS download",
          mode: "stream-up",
          download: "tls",
          custom: true,
        },
        {
          name: "download independent defaults",
          mode: "packet-up",
          download: "tls",
          defaults: true,
        },
        {
          name: "independent QQ TLS download",
          mode: "packet-up",
          download: "tls",
          downloadFingerprint: "qq",
        },
        {
          name: "download independent padding",
          mode: "packet-up",
          download: "tls",
          mismatch: true,
          xrayOnly: true,
        },
        {
          name: "download query",
          mode: "packet-up",
          download: "tls",
          query: true,
          xrayOnly: true,
        },
        {
          name: "download certificate mismatch",
          mode: "packet-up",
          download: "tls",
          rejection: true,
        },
      ] satisfies {
        name: string;
        mode: string;
        custom?: boolean;
        download?: string;
        defaults?: boolean;
        downloadFingerprint?: string;
        mismatch?: boolean;
        query?: boolean;
        xrayOnly?: boolean;
        rejection?: boolean;
      }[]
    ).filter(
      (test) =>
        !process.env.XHTTP_CASE_FILTER ||
        test.name.includes(process.env.XHTTP_CASE_FILTER),
    );
    for (const test of cases) {
      const user = randomUUID(),
        backendPort = await freePort();
      const serverPath = join(temporary, `server-${results.length}.json`);
      const serverConfig = {
        log: { loglevel: "info" },
        inbounds: [
          {
            listen: "127.0.0.1",
            port: backendPort,
            protocol: "vless",
            settings: { clients: [{ id: user }], decryption: "none" },
            streamSettings: {
              network: "xhttp",
              security: "none",
              xhttpSettings: {
                path: "/backend/",
                mode: "auto",
                extra: {
                  xPaddingBytes: "1-8192",
                  scMaxBufferedPosts: 32,
                  scStreamUpServerSecs: "20-40",
                  noSSEHeader: true,
                },
              },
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
      await writeFile(serverPath, JSON.stringify(serverConfig));
      const check: import("node:child_process").SpawnSyncReturns<string> =
        spawnSync(xray, ["run", "-test", "-c", serverPath], {
          encoding: "utf8",
          timeout: 10000,
        });
      assert.equal(check.status, 0, check.stdout + check.stderr);
      const serverProcess = await start(
        xray,
        ["run", "-c", serverPath],
        /Xray .* started/,
      );
      let upload, download;
      const uploadRecords: HttpRecord[] = [],
        downloadRecords: HttpRecord[] = [];
      try {
        upload = await frontend(
          backendPort,
          "/upload/",
          uploadCertificate,
          uploadRecords,
        );
        if (test.download)
          download = await frontend(
            backendPort,
            "/download/",
            test.download === "tls" ? downloadCertificate : null,
            downloadRecords,
          );
        const node = {
          id: results.length + 1,
          name: test.name,
          protocol: "vless",
          host: "127.0.0.1",
          port: (upload.address() as import("node:net").AddressInfo).port,
          tls: {
            enabled: true,
            server_name: "upload.example.test",
            insecure: !!test.rejection,
            alpn: ["h2"],
            fingerprint: "chrome",
          },
          transport: {
            kind: "xhttp",
            mode: test.mode,
            path: "/upload/",
            host: "upload.example.test",
            extra: {
              headers: { "X-Upload": test.name, "X-Shared": "upload" },
              ...(test.custom
                ? {
                    xPaddingBytes: "128-192",
                    noGRPCHeader: true,
                    scMaxEachPostBytes: "16384",
                    scMinPostsIntervalMs: "1-2",
                    scMaxBufferedPosts: 32,
                    scStreamUpServerSecs: "20-40",
                    noSSEHeader: true,
                  }
                : {}),
              xmux: {
                maxConcurrency: "2",
                cMaxReuseTimes: "2-3",
                hMaxRequestTimes: "20-30",
                hMaxReusableSecs: "60-90",
                hKeepAlivePeriod: -1,
              },
            } as XhttpFixtureExtra,
          },
        };
        if (download)
          node.transport.extra.downloadSettings = {
            address: "127.0.0.1",
            port: (download.address() as import("node:net").AddressInfo).port,
            network: "xhttp",
            security: test.download,
            ...(test.download === "tls"
              ? {
                  tlsSettings: {
                    serverName: test.rejection
                      ? "wrong.example.test"
                      : "download.example.test",
                    allowInsecure: false,
                    alpn: test.downloadFingerprint
                      ? ["h2"]
                      : test.defaults
                        ? []
                        : ["http/1.1"],
                    fingerprint:
                      test.downloadFingerprint ??
                      (test.defaults ? "" : "unsafe"),
                  },
                }
              : {}),
            xhttpSettings: {
              path: test.query ? "/download/?token=a%26b" : "/download/",
              host: "",
              ...(!test.defaults
                ? {
                    headers: {
                      "X-Download": test.name,
                      "X-Shared": "download",
                    },
                  }
                : {}),
              ...(test.custom
                ? {
                    xPaddingBytes: "128-192",
                    noGRPCHeader: true,
                    xmux: { maxConnections: "1", hKeepAlivePeriod: 5 },
                  }
                : {}),
              ...(test.mismatch ? { xPaddingBytes: "32-64" } : {}),
            },
          };
        for (const kind of test.xrayOnly ? ["xray"] : ["mihomo", "xray"]) {
          uploadRecords.length = 0;
          downloadRecords.length = 0;
          if (download) download.tlsFailures.length = 0;
          const socksPort = await freePort(),
            path = join(temporary, `client-${results.length}-${kind}.json`);
          let config;
          if (kind === "mihomo") {
            const proxy = nativeProxy(node, user);
            config = {
              "mixed-port": socksPort,
              "allow-lan": false,
              "bind-address": "127.0.0.1",
              mode: "rule",
              "log-level": "debug",
              "find-process-mode": "off",
              dns: { enable: false },
              tls: { "custom-certifactes": certificates },
              proxies: [proxy],
              "proxy-groups": [
                { name: "PROXY", type: "select", proxies: [proxy.name] },
              ],
              rules: ["MATCH,PROXY"],
            };
          } else
            config = {
              log: { loglevel: "info" },
              inbounds: [
                {
                  listen: "127.0.0.1",
                  port: socksPort,
                  protocol: "socks",
                  settings: { auth: "noauth", udp: true, ip: "127.0.0.1" },
                },
              ],
              // Xray 26.11.9 removed allowInsecure=true. Keep its main TLS
              // verified; Mihomo above separately exercises no-inheritance.
              outbounds: [
                xrayOutbound(
                  test.rejection
                    ? { ...node, tls: { ...node.tls, insecure: false } }
                    : node,
                  user,
                  certificates,
                ),
              ],
            };
          await writeFile(path, JSON.stringify(config));
          const binary: string = kind === "mihomo" ? mihomo : xray;
          const args =
            kind === "mihomo"
              ? ["-d", temporary, "-f", path]
              : ["run", "-c", path];
          const configCheck: import("node:child_process").SpawnSyncReturns<string> =
            spawnSync(
              binary,
              kind === "mihomo"
                ? ["-t", ...args]
                : ["run", "-test", "-c", path],
              { encoding: "utf8", timeout: 10000 },
            );
          assert.equal(
            configCheck.status,
            0,
            configCheck.stdout + configCheck.stderr,
          );
          const client = await start(
            binary,
            args,
            kind === "mihomo"
              ? /Mixed\(http\+socks\) proxy listening/
              : /Xray .* started/,
          );
          try {
            await waitForSocksListener(socksPort);
            if (test.rejection) {
              await assert.rejects(
                transfer(
                  socksPort,
                  (tcpEcho.address() as import("node:net").AddressInfo).port,
                  (udpEcho.address() as import("node:net").AddressInfo).port,
                  `${kind} ${test.name}`,
                  true,
                ),
              );
              assert.equal(
                downloadRecords.length,
                0,
                "Certificate mismatch must prevent download HTTP requests",
              );
              assert.ok(
                required(download).tlsFailures.length > 0,
                "The independent endpoint must observe a failed TLS handshake",
              );
              results.push({
                client: kind,
                server: "xray",
                case: test.name,
                downloadCertificateRejected: true,
                uploadInsecureDidNotPropagate: kind === "mihomo",
              });
              console.log(
                `✓ ${kind}: mismatching download certificate rejected${kind === "mihomo" ? " despite upload allowInsecure" : ""}`,
              );
              continue;
            }
            await transfer(
              socksPort,
              (tcpEcho.address() as import("node:net").AddressInfo).port,
              (udpEcho.address() as import("node:net").AddressInfo).port,
              `${kind} ${test.name}`,
            );
            // A second session checks reuse limits without retrying failed traffic.
            await transfer(
              socksPort,
              (tcpEcho.address() as import("node:net").AddressInfo).port,
              (udpEcho.address() as import("node:net").AddressInfo).port,
              `${kind} ${test.name} reused`,
              true,
            );
            assert.ok(uploadRecords.length > 0);
            for (const request of uploadRecords) {
              assert.equal(request.headers["x-upload"], test.name);
              assert.equal(request.headers["x-shared"], "upload");
              assert.equal(request.headers["x-download"], undefined);
              assert.equal(request.servername, "upload.example.test");
              const padding =
                new URL(required(request.headers.referer)).searchParams.get(
                  "x_padding",
                )?.length ?? 0;
              assert.ok(
                test.custom
                  ? padding >= 128 && padding <= 192
                  : padding >= 100 && padding <= 1000,
                `upload padding ${padding}`,
              );
              if (
                test.custom &&
                ["auto", "packet-up"].includes(test.mode) &&
                request.method === "POST"
              )
                assert.ok(
                  request.bodyBytes > 0 && request.bodyBytes <= 16384,
                  `packet-up post size ${request.bodyBytes}`,
                );
              if (
                test.custom &&
                ["stream-up", "stream-one"].includes(test.mode)
              )
                assert.notEqual(
                  request.headers["content-type"],
                  "application/grpc",
                );
            }
            if (download) {
              assert.ok(
                downloadRecords.length > 0,
                "The configured independent download endpoint must be used",
              );
              for (const request of downloadRecords) {
                assert.equal(request.method, "GET");
                assert.equal(
                  request.headers["x-upload"],
                  undefined,
                  "Download must not inherit upload headers",
                );
                assert.equal(
                  request.headers["x-download"],
                  test.defaults ? undefined : test.name,
                );
                assert.equal(
                  request.headers["x-shared"],
                  test.defaults ? undefined : "download",
                );
                assert.equal(request.encrypted, test.download === "tls");
                assert.equal(
                  request.servername,
                  test.download === "tls" ? "download.example.test" : "",
                );
                assert.equal(
                  request.version,
                  test.defaults || test.downloadFingerprint ? "2.0" : "1.1",
                );
                const padding =
                  new URL(required(request.headers.referer)).searchParams.get(
                    "x_padding",
                  )?.length ?? 0;
                assert.ok(
                  test.custom
                    ? padding >= 128 && padding <= 192
                    : test.mismatch
                      ? padding >= 32 && padding <= 64
                      : padding >= 100 && padding <= 1000,
                  `download padding ${padding}`,
                );
                if (test.query) assert.ok(request.url.includes("token=a%26b"));
              }
            }
            results.push({
              client: kind,
              server: "xray",
              case: test.name,
              tcp: true,
              udp: true,
              repeatedTcp: true,
              uploadRequests: uploadRecords.length,
              downloadRequests: downloadRecords.length,
            });
            console.log(
              `✓ ${kind} → Xray: ${test.name}; verified TLS, HTTP headers, TCP + UDP`,
            );
          } catch (error) {
            throw new Error(
              `${kind} ${test.name}: ${error instanceof Error ? error.stack : String(error)}\nCLIENT:\n${client.fixtureLog()}\nSERVER:\n${serverProcess.fixtureLog()}`,
            );
          } finally {
            await stop(client);
          }
        }
      } finally {
        for (const socket of sockets) if ("destroy" in socket) socket.destroy();
        await closeFrontend(upload);
        await closeFrontend(download);
        await stop(serverProcess);
      }
    }
  }
  const evidence = process.env.XHTTP_EVIDENCE_DIR;
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    const binaries = await Promise.all(
      [xray, mihomo].map(async (path) => ({
        binary: path.split("/").at(-1),
        sha256: createHash("sha256")
          .update(await readFile(path))
          .digest("hex"),
        version: spawnSync(path, [path === xray ? "version" : "-v"], {
          encoding: "utf8",
        }).stdout.trim(),
      })),
    );
    await writeFile(
      join(evidence, "xhttp-native-results.json"),
      JSON.stringify(
        { date: new Date().toISOString(), binaries, results },
        null,
        2,
      ) + "\n",
    );
  }
  console.log(
    `${results.filter((r) => r.tcp).length} XHTTP advanced localhost TCP/UDP cases and ${results.filter((r) => r.downloadCertificateRejected).length} certificate rejection checks passed; no cloud nodes or public proxy targets.`,
  );
} finally {
  for (const child of children) await stop(child);
  for (const socket of sockets) if ("destroy" in socket) socket.destroy();
  for (const server of frontends) await closeFrontend(server);
  if (tcpEcho) await new Promise((resolve) => required(tcpEcho).close(resolve));
  if (udpEcho)
    await new Promise<void>((resolve) =>
      required(udpEcho).close(() => resolve()),
    );
  await rm(temporary, { recursive: true, force: true });
}

type Frontend = (
  ReturnType<typeof createH2Server> | ReturnType<typeof createHTTPServer>
) & { tlsFailures: string[] };
type HttpRecord = {
  method?: string | undefined;
  url: string;
  headers: import("node:http").IncomingHttpHeaders;
  servername: string;
  encrypted: boolean;
  version: string;
  bodyBytes: number;
};

type XhttpFixtureExtra = import("./protocol-fixtures.ts").FixtureFields<
  import("../packages/contracts/src/xhttp.ts").XhttpExtra
>;
