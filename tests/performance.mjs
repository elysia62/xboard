import { readFile, mkdir, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  initSync,
  generate_subscription,
  hash_password,
  verify_password,
  prepare_traffic_report,
} from "../packages/wasm/generated/worker/xboard_wasm.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bytes = await readFile(
  resolve(root, "packages/wasm/generated/worker/xboard_wasm_bg.wasm"),
);
const started = performance.now();
initSync({ module: bytes });
const instantiationMs = performance.now() - started;
const rows = [];
const credential = "550e8400-e29b-41d4-a716-446655440000";

for (const count of [10, 100, 1000]) {
  const input = JSON.stringify({
    format: "clash",
    credential,
    nodes: Array.from({ length: count }, (_, i) => ({
      id: i + 1,
      name: `香港节点 ${i + 1}`,
      protocol: "vless",
      host: `node-${i}.example.test`,
      port: 443,
      tags: ["premium", "HK"],
      tls: { enabled: true, server_name: "edge.example.test" },
      transport: { kind: "tcp" },
    })),
  });
  generate_subscription(input);
  const samples = [];
  let outputBytes = 0;
  for (let i = 0; i < 20; i++) {
    const start = performance.now();
    const output = JSON.parse(generate_subscription(input));
    samples.push(performance.now() - start);
    outputBytes = Buffer.byteLength(output.content);
  }
  samples.sort((a, b) => a - b);
  rows.push({
    nodes: count,
    inputBytes: Buffer.byteLength(input),
    outputBytes,
    p50Ms: samples[Math.floor(samples.length * 0.5)],
    p95Ms: samples[Math.floor(samples.length * 0.95)],
  });
}
const traffic = [];
for (const count of [1, 100, 500]) {
  const input = {
    traffic: Object.fromEntries(
      Array.from({ length: count }, (_, i) => [i + 1, [1234567, 7654321]]),
    ),
    rate_bps: 15000,
    rate_time_enable: true,
    rate_time_ranges: [{ start: "08:00", end: "12:00", rate_bps: 12500 }],
    timestamp: 1795942800,
  };
  const samples = [];
  for (let i = 0; i < 120; i++) {
    const start = performance.now();
    const result = JSON.parse(prepare_traffic_report(JSON.stringify(input)));
    if (!result.has_nonzero)
      throw new Error("Benchmark traffic preparation failed");
    if (i >= 20) samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  traffic.push({
    users: count,
    wasmCalls: 1,
    p50Ms: samples[50],
    p95Ms: samples[95],
  });
}
const password = "this is a benchmark fixture password";
const startHash = performance.now();
const hash = hash_password(password, new Uint8Array(16).fill(7));
const hashMs = performance.now() - startHash;
const startVerify = performance.now();
if (!verify_password(password, hash))
  throw new Error("Benchmark password verification failed");
const verifyMs = performance.now() - startVerify;
const result = {
  measuredAt: new Date().toISOString(),
  runtime: process.version,
  platform: `${process.platform}/${process.arch}`,
  note: "Local wall-clock durations, not Cloudflare CPU measurements or an SLA. Includes JS/WASM transfer and JSON parsing; excludes D1, KV and network.",
  wasmBytes: bytes.length,
  instantiationMs,
  subscriptions: rows,
  traffic,
  argon2: { hashMs, verifyMs },
};
console.table(rows);
console.table(traffic);
console.log(
  `WASM initialize ${instantiationMs.toFixed(2)} ms; Argon2 hash ${hashMs.toFixed(2)} ms; verify ${verifyMs.toFixed(2)} ms.`,
);
console.log(result.note);
await mkdir(resolve(root, "build"), { recursive: true });
await writeFile(
  resolve(root, "build/performance.json"),
  JSON.stringify(result, null, 2) + "\n",
);
