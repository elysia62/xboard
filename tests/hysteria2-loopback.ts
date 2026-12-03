import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

// Each socket acts like a UDP forwarding rule on one public port. The reverse
// path stays on the same socket so the peer sees the advertised source port.
export async function localHysteriaPorts(serverPort: number) {
  const sockets = Array.from({ length: 8 }, () => createSocket("udp4"));
  const seen = new Set<number>();
  try {
    await Promise.all(
      sockets.map(async (socket) => {
        let clientPort: number | undefined;
        socket.on("message", (data, sender) => {
          assert.equal(sender.address, "127.0.0.1");
          if (sender.port !== serverPort) {
            clientPort = sender.port;
            seen.add((socket.address() as import("node:net").AddressInfo).port);
            socket.send(data, serverPort, "127.0.0.1");
          } else if (clientPort !== undefined) {
            socket.send(data, clientPort, "127.0.0.1");
          }
        });
        socket.bind(0, "127.0.0.1");
        await once(socket, "listening");
      }),
    );
  } catch (error) {
    for (const socket of sockets) socket.close();
    throw error;
  }
  return {
    ports: sockets
      .map(
        (socket) => (socket.address() as import("node:net").AddressInfo).port,
      )
      .join(","),
    reset() {
      seen.clear();
    },
    async checkHop(send: () => Promise<void>) {
      const deadline = Date.now() + 60_000;
      while (seen.size < 2 && Date.now() < deadline) {
        await delay(700);
        await send();
      }
      assert.ok(
        seen.size >= 2,
        "The client must transmit on at least two distinct forwarded UDP ports",
      );
      await send();
    },
    async close() {
      await Promise.all(
        sockets.map(
          (socket) => new Promise<void>((done) => socket.close(done)),
        ),
      );
    },
  };
}
