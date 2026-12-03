import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

function greeting(port: number) {
  return new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    let settled = false,
      bytes = Buffer.alloc(0);
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      socket.setTimeout(0);
      socket.destroy();
      if (error) reject(error);
      else resolve();
    };
    socket.setTimeout(500, () => finish(new Error("SOCKS greeting timed out")));
    socket.on("error", finish);
    socket.on("close", () => finish(new Error("SOCKS listener not ready")));
    socket.on("connect", () => socket.write(Buffer.from([5, 1, 0])));
    socket.on("data", (data) => {
      bytes = Buffer.concat([bytes, data]);
      if (bytes.length >= 2)
        finish(
          bytes[0] === 5 && bytes[1] === 0
            ? undefined
            : new Error("Unexpected SOCKS greeting"),
        );
    });
  });
}

/** Startup logs can precede the listener resuming after configuration applies.
 * Probe only SOCKS greetings; protocol/TLS handshakes and transfers are not retried. */
export async function waitForSocksListener(port: number) {
  const deadline = Date.now() + 5000;
  let successes = 0;
  while (Date.now() < deadline) {
    try {
      await greeting(port);
      if (++successes === 2) return;
    } catch {
      successes = 0;
    }
    await delay(25);
  }
  throw new Error("Local SOCKS listener did not finish startup");
}
