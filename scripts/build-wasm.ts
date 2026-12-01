import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { recordWasm, sourceDigests } from "./artifacts";
import { replaceDirectory, root, run } from "./common";

if (Bun.argv.length !== 2) throw new Error("Usage: bun run build:wasm");
const source = await sourceDigests(true);
await mkdir(resolve(root, "build"), { recursive: true });
const staged = await mkdtemp(resolve(root, "build/wasm-stage-"));
try {
  await run([
    "wasm-pack",
    "build",
    "crates/xboard-wasm",
    "--target",
    "web",
    "--release",
    "--out-dir",
    resolve(staged, "shared"),
    "--out-name",
    "xboard_wasm",
    "--locked",
  ]);
  await replaceDirectory(
    resolve(staged, "shared"),
    resolve(root, "packages/wasm/generated"),
  );
  await recordWasm(source);
} finally {
  await rm(staged, { recursive: true, force: true });
}
