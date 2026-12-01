#!/usr/bin/env bash
# Shared bun run build entry for local development and Cloudflare Workers Builds.
set -euo pipefail
if [ "$#" -ne 0 ]; then
  echo "Usage: bun run build" >&2
  exit 1
fi
xboard_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$xboard_root"
export PATH="${BUN_INSTALL:-$HOME/.bun}/bin:${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
xboard_bun="$(node -p 'JSON.parse(require("fs").readFileSync("package.json","utf8")).packageManager.split("@")[1]')"
xboard_node="$(cat .node-version)"
if [ "$(node -p 'process.versions.node')" != "$xboard_node" ]; then
  echo "Use Node $xboard_node (set NODE_VERSION in Cloudflare build variables)." >&2
  exit 1
fi
if [ "$(bun --version 2>/dev/null || true)" != "$xboard_bun" ]; then
  curl --proto '=https' --tlsv1.2 -fsSL https://bun.sh/install | bash -s "bun-v$xboard_bun"
fi
if [ "$(bun --version)" != "$xboard_bun" ]; then
  echo "Bun must match packageManager $xboard_bun." >&2
  exit 1
fi
if ! command -v rustup >/dev/null 2>&1; then
  curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable
fi
rustup toolchain install stable --profile minimal --component clippy --component rustfmt --target wasm32-unknown-unknown
if [ "$(wasm-pack --version 2>/dev/null || true)" != "wasm-pack 0.15.1" ]; then
  cargo install wasm-pack --version 0.15.1 --locked
fi
bun install --frozen-lockfile
bun run check:schema
cargo test --workspace --all-features --locked
cargo clippy --workspace --all-features --locked -- -D warnings
# Call the internal builder directly: invoking the package build script would recurse.
bun run scripts/build.ts
bun run preflight --artifacts
