import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { recordWasm, sourceDigests } from "./artifacts";
import { replaceDirectory, root, run } from "./common";

if (Bun.argv.length !== 2) throw new Error("Usage: bun run build:wasm");
const source = await sourceDigests(true);
await mkdir(resolve(root, "build"), { recursive: true });
const staged = await mkdtemp(resolve(root, "build/wasm-stage-"));
try {
  for (const target of ["browser", "worker"]) {
    const args = [
      "wasm-pack",
      "build",
      "crates/xboard-wasm",
      "--target",
      "web",
      "--release",
      "--out-dir",
      resolve(staged, target),
      "--out-name",
      "xboard_wasm",
      "--locked",
    ];
    if (target === "worker") args.push("--features", "server");
    await run(args);
  }
  await mkdir(resolve(root, "packages/wasm/generated"), { recursive: true });
  for (const target of ["browser", "worker"])
    await replaceDirectory(
      resolve(staged, target),
      resolve(root, `packages/wasm/generated/${target}`),
    );
  await recordWasm(source);
} finally {
  await rm(staged, { recursive: true, force: true });
}
