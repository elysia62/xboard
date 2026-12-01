import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { resolve, relative } from "node:path";
import {
  apiConfig,
  exists,
  files,
  replaceDirectory,
  root,
  run,
  writeJson,
} from "./common";

if (Bun.argv.length !== 2) throw new Error("Usage: bun run check:bundle");
// A clean checkout needs the assets directory even for Wrangler's offline Worker validation.
if (!(await exists(resolve(root, "apps/web/dist/.assetsignore"))))
  await run(["bun", "run", "scripts/build-assets.ts"]);
await mkdir(resolve(root, "build"), { recursive: true });
const staged = await mkdtemp(resolve(root, "build/worker-stage-"));
const output = resolve(root, "build/worker");
try {
  await run([
    "bun",
    "x",
    "wrangler",
    "deploy",
    "--dry-run",
    "--config",
    apiConfig,
    "--outdir",
    staged,
  ]);
  const emitted = (await files(staged)).filter((path) =>
    /\.(?:js|mjs|wasm)$/.test(path),
  );
  const bytes = (
    await Promise.all(emitted.map(async (path) => (await stat(path)).size))
  ).reduce((a, b) => a + b, 0);
  const wasm = emitted.filter((path) => path.endsWith(".wasm"));
  if (wasm.length !== 1)
    throw new Error("Worker must contain exactly one shared WASM module");
  const shared = await readFile(
    resolve(root, "packages/wasm/generated/xboard_wasm_bg.wasm"),
  );
  if (!shared.equals(await readFile(wasm[0]!)))
    throw new Error("Worker WASM differs from the shared Rust artifact");
  if (bytes > 8 * 1024 * 1024)
    throw new Error(
      "Worker exceeds the project bundle budget of 8 MiB; inspect the dependency change",
    );
  const names = emitted.map((path) => relative(staged, path));
  await replaceDirectory(staged, output);
  await writeJson(resolve(root, "build/bundle.json"), {
    bytes,
    files: names.map((path) => relative(root, resolve(output, path))),
  });
  console.log(
    `Worker bundle verified: ${(bytes / 1024).toFixed(1)} KiB, ${emitted.length} modules. No deployment performed.`,
  );
} finally {
  await rm(staged, { recursive: true, force: true });
}
