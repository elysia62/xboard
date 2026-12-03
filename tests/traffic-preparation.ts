import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as worker from "../packages/wasm/generated/xboard_wasm.js";

worker.initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
assert.equal(
  typeof worker.prepare_traffic_report,
  "function",
  "Shared WASM exports the pure batch calculator",
);
assert.equal(
  Reflect.get(worker, "bill_bytes"),
  undefined,
  "The obsolete per-counter WASM API is removed",
);
const defaults = {
  rate_bps: 10000,
  rate_time_enable: false,
  rate_time_ranges: [],
  timestamp: 1796032800,
};
type Prepared = {
  rate_bps: number;
  rows_json: string;
  identity_json: string;
  has_nonzero: boolean;
};
const prepare = (
  traffic: unknown,
  patch: Record<string, unknown> = {},
): Prepared =>
  JSON.parse(
    worker.prepare_traffic_report(
      JSON.stringify({ ...defaults, traffic, ...patch }),
    ),
  );
const at = (time: string) => Date.parse("2026-11-29T" + time + "Z") / 1000;
const schedule = {
  rate_time_enable: true,
  rate_time_ranges: [
    { start: "12:00", end: "24:00", rate_bps: 20000 },
    { start: "08:00", end: "12:00", rate_bps: 15000 },
  ],
};
const samples = [
  "07:59:59",
  "08:00:00",
  "11:59:59",
  "12:00:00",
  "23:59:59",
  "00:00:00",
];
assert.deepEqual(
  samples.map(
    (time) =>
      prepare({ 1: [101, 201] }, { ...schedule, timestamp: at(time) }).rate_bps,
  ),
  [10000, 15000, 15000, 20000, 20000, 10000],
);
assert.equal(
  prepare({}, { ...schedule, rate_time_enable: false }).rate_bps,
  10000,
);
const first = prepare({ 10: [0, 0], 2: [101, 201] }, { rate_bps: 15000 });
assert.deepEqual(JSON.parse(first.rows_json), [
  [2, 101, 201, 152, 302],
  [10, 0, 0, 0, 0],
]);
assert.equal(first.identity_json, "[[2,101,201],[10,0,0]]");
assert.equal(first.has_nonzero, true);
const free = prepare({ 2: [101, 201], 10: [0, 0] }, { rate_bps: 0 });
assert.equal(free.identity_json, first.identity_json);
assert.equal(free.has_nonzero, true);
assert.deepEqual(JSON.parse(free.rows_json), [
  [2, 101, 201, 0, 0],
  [10, 0, 0, 0, 0],
]);
assert.equal(prepare({ 2: [0, 0] }).has_nonzero, false);
assert.equal(prepare({}).rows_json, "[]");
assert.notEqual(
  prepare({ 2: [0, 0] }).identity_json,
  prepare({}).identity_json,
);

// Independent BigInt oracle across varied counters and rates, including the
// 500-user maximum. This checks the actual generated server WASM boundary.
let seed = 0x12345678;
function random() {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return seed >>> 0;
}
const safe = BigInt(Number.MAX_SAFE_INTEGER);
for (const count of [1, 10, 100, 500] as const) {
  for (const rate of [0, 1, 3333, 10000, 15001, 1000000] as const) {
    const traffic = Object.fromEntries(
      Array.from({ length: count }, (_, i) => [
        count - i,
        [random() * 1000, random() * 1000] as [number, number],
      ]),
    );
    const output = prepare(traffic, { rate_bps: rate });
    const expected = Object.entries(traffic)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([uid, [u, d]]) => {
        const bill = (value: number) =>
          Number((BigInt(value) * BigInt(rate) + 9999n) / 10000n);
        return [Number(uid), u, d, bill(u), bill(d)];
      });
    assert.deepEqual(JSON.parse(output.rows_json), expected);
    assert.deepEqual(
      JSON.parse(output.identity_json),
      expected.map((row) => row.slice(0, 3)),
    );
  }
}
for (const rate of [1, 9999, 10000, 10001, 1000000] as const) {
  const billed = (safe * BigInt(rate) + 9999n) / 10000n;
  if (billed > safe)
    assert.throws(() =>
      prepare({ 2147483647: [Number(safe), 0] }, { rate_bps: rate }),
    );
  else
    assert.equal(
      JSON.parse(
        prepare({ 2147483647: [Number(safe), 0] }, { rate_bps: rate })
          .rows_json,
      )[0][3],
      Number(billed),
    );
}
for (const invalid of [
  null,
  [],
  true,
  "{}",
  { 0: [1, 2] },
  { "01": [1, 2] },
  { "1e1": [1, 2] },
  { 2147483648: [1, 2] },
  { 1: [1] },
  { 1: [1, 2, 3] },
  { 1: ["1", 2] },
  { 1: [1.1, 2] },
  { 1: [-1, 2] },
  { 1: [Number.MAX_SAFE_INTEGER + 1, 0] },
  { 1: [null, 0] },
  Object.fromEntries(Array.from({ length: 501 }, (_, i) => [i + 1, [0, 0]])),
] as const)
  assert.throws(() => prepare(invalid));
for (const patch of [
  { rate_bps: -1 },
  { rate_bps: 1000001 },
  { timestamp: -1 },
  { timestamp: 253402300800 },
  { rate_time_enable: 1 },
  { extra: true },
  { rate_time_ranges: [{ start: "24:00", end: "24:00", rate_bps: 1 }] },
  { rate_time_ranges: [{ start: "00:00", end: "25:00", rate_bps: 1 }] },
  {
    rate_time_ranges: [
      { start: "00:00", end: "01:00", rate_bps: 1 },
      { start: "00:30", end: "02:00", rate_bps: 1 },
    ],
  },
] as const)
  assert.throws(() => prepare({}, patch));
const raw = JSON.stringify({ ...defaults, traffic: { 1: [1, 2] } });
assert.throws(() =>
  worker.prepare_traffic_report(
    raw.replace('"1":[1,2]', '"1":[1,2],"1":[3,4]'),
  ),
);
assert.throws(() => worker.prepare_traffic_report(" ".repeat(262145)));
console.log(
  "Traffic WASM: UTC boundaries, exact billing, 500-user batches, stable identity, strict input and shared module exports passed",
);
