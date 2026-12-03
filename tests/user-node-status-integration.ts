import type { UserNodeStatus } from "@xboard/api-client";
import assert from "node:assert/strict";
import { harness, A, U, now } from "./harness.ts";
const h = await harness(3);
try {
  await h.grant(2);
  await h.api(A + "/server/manage/save", 1, {
    name: "Hong Kong",
    type: "vless",
    host: "private.example.test",
    port: 443,
    server_port: 443,
    group_ids: [1],
    tags: ["香港"],
    rate_bps: 15000,
    protocol_settings: { tls: { enabled: true } },
  });
  await h.api(U + "/server/status", 0, undefined, 401);
  const snapshot = () => h.api<UserNodeStatus[]>(U + "/server/status", 2);
  const first = await snapshot();
  assert.deepEqual(first, [
    {
      id: 1,
      name: "Hong Kong",
      tags: ["香港"],
      online: false,
      rate_bps: 15000,
    },
  ]);
  await h.run(
    "INSERT INTO node_status(node_id,last_seen_at) VALUES(1,?)",
    now(),
  );
  assert.equal((await snapshot())[0]!.online, true);
  await h.run("UPDATE node_status SET last_seen_at=?", now() - 301);
  assert.equal((await snapshot())[0]!.online, false);
  assert.equal(
    (await h.request(U + "/server/status", 2)).headers.get("cache-control"),
    "private, no-store",
  );
  await h.run("UPDATE v2_user SET banned=1 WHERE id=2");
  await h.api(U + "/server/status", 2, undefined, 401);
  console.log(
    "✓ authenticated node status reads live heartbeats/rates without exposing private settings or caching stale state",
  );
} finally {
  await h.dispose();
}
