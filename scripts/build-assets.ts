import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { replaceDirectory, root, run } from "./common";
import { publicBuildInputs } from "./preflight";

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
