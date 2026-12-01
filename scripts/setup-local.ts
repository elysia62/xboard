import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { apiConfig, databaseScope, root, run } from "./common";

const { flags } = databaseScope(["--local", ...Bun.argv.slice(2)]);
await run(["bun", "run", "scripts/generate-schema.ts", "--check"]);

// Exclusive creation preserves an existing developer configuration and its secrets.
try {
  const file = await open(resolve(root, "apps/api/.dev.vars"), "wx", 0o600);
  try {
    const token = Buffer.from(
      crypto.getRandomValues(new Uint8Array(32)),
    ).toString("hex");
    await file.writeFile(
      [
        "ENVIRONMENT=development",
        "APP_URL=http://localhost:5173",
        "API_URL=http://localhost:8787",
        "ALLOWED_ORIGINS=http://localhost:5173,http://localhost:5174,http://127.0.0.1:5173,http://127.0.0.1:5174",
        `NODE_TOKEN=${token}`,
        "",
      ].join("\n"),
    );
    console.log("Created apps/api/.dev.vars with a random local node token.");
  } finally {
    await file.close();
  }
} catch (error) {
  if (!(error instanceof Error && "code" in error && error.code === "EEXIST"))
    throw error;
  console.log("Keeping existing apps/api/.dev.vars.");
}
await run([
  "bun",
  "x",
  "wrangler",
  "d1",
  "migrations",
  "apply",
  "DB",
  ...flags,
  "--config",
  apiConfig,
]);
console.log(
  "Local D1 is ready. Create an administrator with bun run admin:create --local.",
);
