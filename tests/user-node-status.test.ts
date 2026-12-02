import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import type { Env } from "../apps/api/src/env";
import type { UserRow } from "@xboard/database";
import * as wasm from "../packages/wasm/generated/xboard_wasm.js";

wasm.initSync({
  module: readFileSync(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
mock.module("@xboard/wasm/worker", () => wasm);
const { visibleNodeStatus } =
  await import("../apps/api/src/modules/subscriptions");
const sql = new Database(":memory:");
const timestamp = 1800000000;
const clock = Date.now;
const user = {
  group_id: 1,
  banned: 0,
  expired_at: timestamp + 3600,
  transfer_enable: 1000,
  u: 0,
  d: 0,
} as UserRow;
const env = {
  DB: {
    prepare: (query: string) => ({
      bind: (...values: (number | string | null)[]) => ({
        all: async () => ({ results: sql.query(query).all(...values) }),
      }),
    }),
  },
} as unknown as Env;

beforeAll(() => {
  Date.now = () => timestamp * 1000;
  sql.exec(
    readFileSync(
      new URL(
        "../packages/database/migrations/0001_schema.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  sql.run("INSERT INTO v2_server_group(id,name) VALUES(1,'One'),(2,'Two')");
  for (let id = 1; id <= 6; id++) {
    sql.run(
      "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids,tags) VALUES(?,?,'vless','private.test',443,443,'[1]','[\"香港\"]')",
      [id, `Node ${id}`],
    );
  }
  sql.run("UPDATE v2_server SET rate_bps=0 WHERE id=1");
  sql.run("UPDATE v2_server SET rate_bps=15000 WHERE id=2");
  sql.run(
    "UPDATE v2_server SET rate_time_enable=1,rate_time_ranges=? WHERE id=3",
    [JSON.stringify([{ start: "00:00", end: "24:00", rate_bps: 25000 }])],
  );
  sql.run(
    "UPDATE v2_server SET parent_id=3,rate_time_enable=1,rate_time_ranges=(SELECT rate_time_ranges FROM v2_server WHERE id=3) WHERE id=4",
  );
  sql.run("UPDATE v2_server SET group_ids='[2]' WHERE id=5");
  sql.run("UPDATE v2_server SET show=0 WHERE id=6");
  sql.run(
    "INSERT INTO node_status(node_id,last_seen_at) VALUES(1,?),(2,?),(3,?)",
    [timestamp, timestamp - 300, timestamp - 299],
  );
});
afterAll(() => {
  Date.now = clock;
  sql.close();
  mock.restore();
});

test("live state follows heartbeat, five-minute boundary, aliases and WASM rates", async () => {
  const nodes = await visibleNodeStatus(env, user);
  expect(nodes.map((n) => [n.id, n.online, n.rate_bps])).toEqual([
    [1, true, 0],
    [2, false, 15000],
    [3, true, 25000],
    [4, true, 25000],
  ]);
  expect(Object.keys(nodes[0]!).sort()).toEqual([
    "id",
    "name",
    "online",
    "rate_bps",
    "tags",
  ]);
  sql.run("UPDATE node_status SET last_seen_at=? WHERE node_id=1", [
    timestamp + 1,
  ]);
  expect((await visibleNodeStatus(env, user))[0]!.online).toBe(false);
  sql.run("DELETE FROM node_status WHERE node_id=1");
  expect((await visibleNodeStatus(env, user))[0]!.online).toBe(false);
  sql.run("UPDATE node_status SET last_seen_at=? WHERE node_id=2", [timestamp]);
  expect((await visibleNodeStatus(env, user))[1]!.online).toBe(true);
});

test("visibility, quota, disabled parents and inactive accounts remain enforced", async () => {
  sql.run("UPDATE v2_server SET transfer_enable=100 WHERE id=3");
  sql.run("INSERT INTO node_traffic(node_id,u,d) VALUES(3,50,50)");
  expect((await visibleNodeStatus(env, user)).map((n) => n.id)).toEqual([1, 2]);
  sql.run("UPDATE node_traffic SET u=0,d=0 WHERE node_id=3");
  expect((await visibleNodeStatus(env, user)).map((n) => n.id)).toEqual([
    1, 2, 3, 4,
  ]);
  sql.run("UPDATE v2_server SET enabled=0 WHERE id=3");
  expect((await visibleNodeStatus(env, user)).map((n) => n.id)).toEqual([1, 2]);
  for (const patch of [
    { banned: 1 },
    { expired_at: timestamp },
    { u: 1000 },
    { group_id: 2 },
  ]) {
    const result = await visibleNodeStatus(env, { ...user, ...patch });
    expect(result.map((n) => n.id)).toEqual("group_id" in patch ? [5] : []);
  }
});
