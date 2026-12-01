import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { exists, files, root, writeJson } from "./common";

type Digests = Record<string, string>;
export type Target = "worker" | "assets";
export const outputDirectories: Record<Target, string> = {
  worker: "build/worker",
  assets: "apps/web/dist",
};
const ignored = new Set([
  "node_modules",
  "target",
  "dist",
  "build",
  "generated",
  ".wrangler",
]);
const sourceRoots = ["apps", "packages", "crates", "scripts"];
const rootSources = [
  "Cargo.toml",
  "Cargo.lock",
  "bun.lock",
  "package.json",
  "rust-toolchain.toml",
  "wrangler.jsonc",
  ".node-version",
];

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries
      .filter(
        (entry) =>
          (!entry.name.startsWith(".") || entry.name === ".assetsignore") &&
          !ignored.has(entry.name) &&
          !entry.name.endsWith(".log"),
      )
      .map(async (entry) => {
        const path = resolve(directory, entry.name);
        if (entry.isSymbolicLink())
          throw new Error(
            `Source symlink is unsupported: ${relative(root, path)}`,
          );
        return entry.isDirectory() ? sourceFiles(path) : [path];
      }),
  );
  return nested.flat();
}

async function hashFiles(
  paths: string[],
  base = root,
  prefix = "",
): Promise<Digests> {
  const entries = await Promise.all(
    paths.sort().map(
      async (path) =>
        [
          prefix + relative(base, path).replaceAll("\\", "/"),
          createHash("sha256")
            .update(await readFile(path))
            .digest("hex"),
        ] as const,
    ),
  );
  return Object.fromEntries(entries);
}

export async function sourceDigests(wasmOnly = false): Promise<Digests> {
  const directories = wasmOnly ? ["crates"] : sourceRoots;
  const paths = (
    await Promise.all(
      directories.map((name) => sourceFiles(resolve(root, name))),
    )
  ).flat();
  for (const name of rootSources.filter(
    (name) => !wasmOnly || name.startsWith("Cargo") || name.startsWith("rust-"),
  )) {
    const path = resolve(root, name);
    if (await exists(path)) paths.push(path);
  }
  if (wasmOnly) paths.push(resolve(root, "scripts/build-wasm.ts"));
  // Secret dotfiles are never opened; public .node-version and .assetsignore are tracked.
  return hashFiles(paths);
}

export async function artifactDigests(
  target: Target,
  snapshot?: string,
): Promise<Digests> {
  const directory = snapshot ?? resolve(root, outputDirectories[target]);
  return hashFiles(
    await files(directory),
    directory,
    outputDirectories[target] + "/",
  );
}

export async function directoryDigests(directory: string): Promise<Digests> {
  return hashFiles(await files(directory), directory);
}

export function assertUnchanged(
  expected: unknown,
  actual: Digests,
  label: string,
): void {
  if (!expected || typeof expected !== "object" || Array.isArray(expected))
    throw new Error(`${label}: invalid manifest; run bun run build`);
  const previous = expected as Record<string, unknown>;
  const differences = [
    ...new Set([...Object.keys(previous), ...Object.keys(actual)]),
  ].filter((path) => previous[path] !== actual[path]);
  if (differences.length)
    throw new Error(
      `${label} changed (${differences.slice(0, 3).join(", ")}); run bun run build again`,
    );
}

export async function recordWasm(source: Digests): Promise<void> {
  assertUnchanged(
    source,
    await sourceDigests(true),
    "Rust sources during build",
  );
  const artifacts = await hashFiles(
    (
      await Promise.all(
        ["browser", "worker"].map((target) =>
          files(resolve(root, `packages/wasm/generated/${target}`)),
        ),
      )
    ).flat(),
  );
  await writeJson(resolve(root, "build/wasm.json"), {
    version: 1,
    source,
    artifacts,
  });
}

export async function wasmIsCurrent(): Promise<boolean> {
  try {
    const manifest = JSON.parse(
      await readFile(resolve(root, "build/wasm.json"), "utf8"),
    ) as { version?: number; source?: unknown; artifacts?: unknown };
    if (manifest.version !== 1) return false;
    assertUnchanged(manifest.source, await sourceDigests(true), "WASM sources");
    const artifacts = await hashFiles(
      (
        await Promise.all(
          ["browser", "worker"].map((target) =>
            files(resolve(root, `packages/wasm/generated/${target}`)),
          ),
        )
      ).flat(),
    );
    assertUnchanged(manifest.artifacts, artifacts, "WASM artifacts");
    return true;
  } catch {
    return false;
  }
}

export async function recordRelease(source: Digests): Promise<void> {
  assertUnchanged(source, await sourceDigests(), "Sources during build");
  const targets = Object.keys(outputDirectories) as Target[];
  const artifacts = Object.fromEntries(
    await Promise.all(
      targets.map(async (target) => [target, await artifactDigests(target)]),
    ),
  );
  await writeJson(resolve(root, "build/release.json"), {
    version: 1,
    created_at: new Date().toISOString(),
    source,
    artifacts,
  });
}

export async function verifyRelease(targets: Target[]): Promise<void> {
  let manifest: {
    version?: number;
    source?: unknown;
    artifacts?: Partial<Record<Target, unknown>>;
  };
  try {
    manifest = JSON.parse(
      await readFile(resolve(root, "build/release.json"), "utf8"),
    );
  } catch {
    throw new Error(
      "Missing or unreadable build/release.json; run bun run build first",
    );
  }
  if (manifest.version !== 1)
    throw new Error("Unsupported release manifest; run bun run build");
  assertUnchanged(
    manifest.source,
    await sourceDigests(),
    "Release sources/configuration",
  );
  for (const target of targets) {
    assertUnchanged(
      manifest.artifacts?.[target],
      await artifactDigests(target),
      `${target} artifacts`,
    );
    const directory = resolve(root, outputDirectories[target]);
    for (const required of target === "worker"
      ? ["index.js"]
      : [
          "index.html",
          "admin/index.html",
          "404.html",
          ".assetsignore",
          "_headers",
        ]) {
      if (!(await exists(resolve(directory, required))))
        throw new Error(
          `Missing ${target} runtime artifact ${required}; run bun run build`,
        );
    }
    if (target === "assets") {
      for (const obsolete of ["_worker.js", "_routes.json"])
        if (await exists(resolve(directory, obsolete)))
          throw new Error(
            `Obsolete Pages runtime artifact ${obsolete} in static assets; run bun run build`,
          );
    }
  }
}
