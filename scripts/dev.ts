import { createServer } from "node:net";
import { resolve } from "node:path";
import { wasmIsCurrent } from "./artifacts";
import { apiConfig, root } from "./common";
import { configurations } from "./preflight";
import { startGroup, stopGroups } from "./processes";
import type { ProcessGroup } from "./processes";

if (Bun.argv.length !== 2) throw new Error("Usage: bun run dev");
await configurations();
for (const port of [8787, 5173, 5174]) {
  await new Promise<void>((resolve, reject) => {
    const server = createServer();
    server.once("error", () =>
      reject(
        new Error(
          `Development port ${port} is occupied; stop the existing service before bun run dev`,
        ),
      ),
    );
    server.listen(port, "127.0.0.1", () =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
}
const groups: ProcessGroup[] = [];
let interrupted = false;
let stopping: Promise<void> | undefined;
function stop(): Promise<void> {
  return (stopping ??= stopGroups(groups));
}
function interrupt(): void {
  interrupted = true;
  void stop();
}
process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);
try {
  async function prepare(command: string[]): Promise<void> {
    if (interrupted) return;
    const group = startGroup(command);
    groups.push(group);
    const code = await group.exited;
    await stopGroups([group]);
    groups.splice(groups.indexOf(group), 1);
    if (!interrupted && code !== 0)
      throw new Error(`Development preparation failed (exit ${code})`);
  }
  if (!(await wasmIsCurrent()))
    await prepare(["bun", "run", "scripts/build-wasm.ts"]);
  await prepare(["bun", "run", "scripts/build-assets.ts"]);
  await prepare(["bun", "run", "scripts/setup-local.ts"]);
  if (!interrupted) {
    const commands = [
      [
        resolve(root, "node_modules/.bin/wrangler"),
        "dev",
        "--config",
        apiConfig,
        "--port",
        "8787",
        "--ip",
        "127.0.0.1",
      ],
      ["bun", "run", "--cwd", "apps/user-web", "dev"],
      ["bun", "run", "--cwd", "apps/admin-web", "dev"],
    ];
    const services = commands.map((command) => {
      const group = startGroup(command);
      groups.push(group);
      return group;
    });
    console.log(
      "User: http://127.0.0.1:5173  Admin: http://127.0.0.1:5173/admin/  API: http://127.0.0.1:8787",
    );
    const { code, index } = await Promise.race(
      services.map(async (group, index) => ({
        code: await group.exited,
        index,
      })),
    );
    if (!interrupted)
      console.error(
        `[dev] ${["API", "User", "Admin"][index]} exited (${code}); stopping the remaining services.`,
      );
    process.exitCode = interrupted ? 0 : code;
  }
} finally {
  await stop();
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
}
