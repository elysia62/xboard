import { recordRelease, sourceDigests, wasmIsCurrent } from "./artifacts";
import { run } from "./common";
import { buildAssets } from "./build-assets";
import { configurations, publicBuildInputs } from "./preflight";

if (Bun.argv.length !== 2) throw new Error("Usage: bun run build");
const source = await sourceDigests();
await configurations();
await publicBuildInputs();
if (!(await wasmIsCurrent()))
  await run(["bun", "run", "scripts/build-wasm.ts"]);
else
  console.log(
    "WASM source and artifacts are unchanged; reusing the verified build.",
  );
await run(["bun", "run", "typecheck"]);
await buildAssets();
await run(["bun", "run", "scripts/check-bundle.ts"]);
await recordRelease(source);
console.log(
  "Release recorded in build/release.json. Source/configuration and deployed artifacts are fingerprinted; no cloud writes occurred.",
);
