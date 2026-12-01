import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { resolve } from "node:path";
import { replaceDirectory, root, run } from "./common";
import { publicBuildInputs } from "./preflight";

/** Vite emits the same shared module for each SPA; publish it at one URL. */
async function shareWasm(dist: string): Promise<void> {
  const userAssets = resolve(dist, "assets"),
    adminAssets = resolve(dist, "admin/assets");
  const names = await Promise.all(
    [userAssets, adminAssets].map(async (directory) =>
      (await readdir(directory)).filter((name) => name.endsWith(".wasm")),
    ),
  );
  const name = names[0]![0];
  if (!name || names.some((files) => files.length !== 1 || files[0] !== name))
    throw new Error("Both applications must use the same single WASM artifact");
  const shared = await readFile(
    resolve(root, "packages/wasm/generated/xboard_wasm_bg.wasm"),
  );
  for (const directory of [userAssets, adminAssets])
    if (!shared.equals(await readFile(resolve(directory, name))))
      throw new Error("Frontend WASM differs from the shared Rust artifact");
  let references = 0;
  for (const file of await readdir(adminAssets)) {
    if (!file.endsWith(".js")) continue;
    const path = resolve(adminAssets, file),
      source = await readFile(path, "utf8");
    const updated = source.replaceAll(
      "/admin/assets/" + name,
      "/assets/" + name,
    );
    if (updated !== source) {
      references++;
      await writeFile(path, updated);
    }
  }
  if (!references)
    throw new Error("Admin WASM reference was not found in the Vite output");
  await rm(resolve(adminAssets, name));
}

/** Both SPAs are one static collection uploaded with the only Worker. */
export async function buildAssets(): Promise<void> {
  await publicBuildInputs();
  await mkdir(resolve(root, "build"), { recursive: true });
  const staged = await mkdtemp(resolve(root, "build/assets-stage-"));
  const dist = resolve(staged, "dist");
  try {
    for (const target of ["user", "admin"] as const) {
      const directory = resolve(root, `apps/${target}-web`);
      const application = resolve(staged, target);
      await run(
        ["bun", "x", "vite", "build", "--outDir", application, "--emptyOutDir"],
        directory,
        { ...process.env, NODE_ENV: "production" },
      );
      await cp(application, target === "user" ? dist : resolve(dist, "admin"), {
        recursive: true,
      });
    }
    await shareWasm(dist);
    await cp(resolve(root, "apps/web/public"), dist, { recursive: true });
    // Atomic directory replacement removes stale Pages functions and keeps the old pair on failure.
    await replaceDirectory(dist, resolve(root, "apps/web/dist"));
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  if (Bun.argv.length !== 2) throw new Error("Usage: bun run build:assets");
  await buildAssets();
}
