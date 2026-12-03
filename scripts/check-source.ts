import { root } from "./common";

// Generated browser bundles, wasm-bindgen glue and Worker test modules are JS
// runtime artifacts. The maintained source directories use TypeScript or Rust.
const source = new Bun.Glob(
  "{apps/*/src,apps/*/tests,packages/*/src,scripts,tests}/**/*.{js,mjs,cjs}",
);
const javascript = [...source.scanSync({ cwd: root })].sort();
if (javascript.length)
  throw new Error(
    "Maintained source must use TypeScript or Rust:\n" + javascript.join("\n"),
  );
console.log(
  "Source language check passed: maintained code uses TypeScript and Rust.",
);
