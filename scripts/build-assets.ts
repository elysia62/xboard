import { cp, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { replaceDirectory, root, run } from "./common";
import { publicBuildInputs } from "./preflight";

/** Only administrator previews need WASM in a browser. Verify their copy against the Worker module. */
async function verifyAdminWasm(dist: string): Promise<void> {
  if (
    (await readdir(resolve(dist, "assets"))).some((name) =>
      name.endsWith(".wasm"),
    )
  )
    throw new Error("Unexpected WASM in the subscriber application");
  const adminAssets = resolve(dist, "admin/assets");
  const modules = (await readdir(adminAssets)).filter((name) =>
    name.endsWith(".wasm"),
  );
  if (modules.length !== 1)
    throw new Error("Administrator previews require one WASM module");
  const shared = await readFile(
    resolve(root, "packages/wasm/generated/xboard_wasm_bg.wasm"),
  );
  if (!shared.equals(await readFile(resolve(adminAssets, modules[0]!))))
    throw new Error("Administrator WASM differs from the Worker module");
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
    await verifyAdminWasm(dist);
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
