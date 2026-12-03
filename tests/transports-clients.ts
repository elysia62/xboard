import { required } from "./test-types.ts";
import type { SubscriptionOutput } from "../packages/contracts/src/index.ts";
import assert from "node:assert/strict";
import { createServer, createConnection } from "node:net";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { waitForSocksListener } from "./native-client-helpers.ts";
import {
  initSync,
  generate_subscription,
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
const temporary = await mkdtemp(join(tmpdir(), "xboard-transport-wire-"));
const credential = "550e8400-e29b-41d4-a716-446655440000";
function render(
  format: string,
  kind: string,
  path: string,
  port = 12345,
): SubscriptionOutput {
  return JSON.parse(
    generate_subscription(
      JSON.stringify({
        format,
        credential,
        nodes: [
          {
            id: 1,
            name: "Wire fixture",
            protocol: "vless",
            host: "127.0.0.1",
            port,
            tls: { enabled: false },
            transport: { kind, path, host: "localhost" },
          },
        ],
      }),
    ),
  );
}
async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as import("node:net").AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
async function stop(child: import("node:child_process").ChildProcess) {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    await Promise.race([once(child, "exit"), delay(1500)]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await once(child, "exit");
    }
  }
}
async function capture(kind: string, format: string, path: string) {
  let complete!: (value: string) => void,
    child:
      | import("node:child_process").ChildProcessByStdio<
          null,
          import("node:stream").Readable,
          import("node:stream").Readable
        >
      | undefined,
    socket: import("node:net").Socket | undefined,
    log = "";
  const seen = new Promise<string>((resolve) => {
    complete = resolve;
  });
  const peers = new Set<import("node:net").Socket>();
  const server = createServer((peer) => {
    peers.add(peer);
    peer.on("error", () => {});
    peer.on("close", () => peers.delete(peer));
    let data = "";
    peer.on("data", (chunk) => {
      data += chunk.toString();
      if (data.includes("\r\n\r\n")) {
        complete(required(data.split("\r\n")[0]));
        peer.destroy();
      }
    });
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = await freePort();
    const config = JSON.parse(
      render(
        format,
        kind,
        "/probe",
        (server.address() as import("node:net").AddressInfo).port,
      ).content,
    );
    // Intentionally bypass the project's filters for this negative native-core
    // experiment. The request target explains why these combinations are excluded.
    if (format === "clash") {
      Object.assign(config, {
        "mixed-port": port,
        "allow-lan": false,
        "bind-address": "127.0.0.1",
        "find-process-mode": "off",
        dns: { enable: false },
      });
      config.proxies[0]["ws-opts"].path = path;
    } else {
      config.inbounds[0].listen_port = port;
      config.log.level = "info";
      config.outbounds[2].transport.path = path;
    }
    const file = join(temporary, `${kind}-${format}.json`);
    await writeFile(file, JSON.stringify(config), { mode: 0o600 });
    child = spawn(
      required(format === "clash" ? mihomo : sing),
      format === "clash" ? ["-d", temporary, "-f", file] : ["run", "-c", file],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    for (const output of [child.stdout, child.stderr])
      output.on("data", (chunk) => {
        log = (log + chunk).slice(-12000);
      });
    let ready = false;
    for (let i = 0; i < 200; i++) {
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error("Native client exited: " + log);
      if (
        (format === "clash"
          ? /Start initial compatible provider PROXY/
          : /sing-box started/
        ).test(log)
      ) {
        ready = true;
        break;
      }
      await delay(25);
    }
    assert.ok(ready, log);
    await waitForSocksListener(port);
    socket = createConnection({ host: "127.0.0.1", port });
    socket.on("error", () => {});
    await once(socket, "connect");
    socket.write(Buffer.from([5, 1, 0]));
    const [greeting] = await once(socket, "data");
    assert.deepEqual(greeting, Buffer.from([5, 0]));
    // The fixture rejects the HTTP handshake. No connection reaches this destination.
    socket.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, 0, 9]));
    socket.write(Buffer.from("request-target-probe"));
    return await Promise.race([
      seen,
      delay(5000, undefined, { ref: false }).then(() => {
        throw new Error("Request capture timed out: " + log);
      }),
    ]);
  } finally {
    socket?.destroy();
    for (const peer of peers) peer.destroy();
    if (child) await stop(child);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
try {
  assert.equal(render("sing_box", "ws", "/proxy?token=one%26two").count, 0);
  assert.equal(render("clash", "ws", "/proxy?token=one%26two").count, 1);
  assert.equal(render("clash", "xhttp", "/proxy?token=one%26two").count, 0);
  assert.equal(render("base64", "xhttp", "/proxy?token=one%26two").count, 1);
  for (const path of ["/upgrade?token=value", "/up%67rade", "/bad%"])
    assert.throws(() => render("clash", "httpupgrade", path));
  console.log(
    "✓ WASM filters query semantics that native clients cannot express and rejects ambiguous HTTPUpgrade paths",
  );
  for (const kind of ["ws", "httpupgrade"])
    for (const format of ["clash", "sing_box"]) {
      const target = await capture(kind, format, "/proxy?token=one%26two");
      assert.equal(
        target,
        format === "clash"
          ? "GET /proxy?token=one%26two HTTP/1.1"
          : "GET /proxy%3Ftoken=one&two HTTP/1.1",
      );
      console.log(`✓ ${format} ${kind}: ${target}`);
    }
  console.log(
    "Native request-target checks passed; only loopback HTTP handshakes were captured.",
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
