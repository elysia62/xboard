import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, link, mkdir, mkdtemp, open, stat, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { apiConfig, databaseScope, run } from "./common";
import { configurations } from "./preflight";
import { BACKUP_FORMAT, normalizeExport } from "./backup-sql";

const args = Bun.argv.slice(2);
const outIndex = args.indexOf("--out");
const output = outIndex === -1 ? undefined : args[outIndex + 1];
if (
  !output ||
  output.startsWith("--") ||
  args.filter((arg) => arg === "--out").length !== 1
)
  throw new Error(
    "Usage: bun run db:backup --local|--remote --out /secure/path/backup.sql",
  );
const { scope, flags } = databaseScope(
  args.filter((_, index) => index !== outIndex && index !== outIndex + 1),
);
if (flags.length !== 1)
  throw new Error(
    "Pinned Wrangler d1 export does not support --persist-to; backup --local uses apps/api/.wrangler/state only",
  );
const config = await configurations(scope === "--remote");
const target = resolve(output);
await mkdir(dirname(target), { recursive: true, mode: 0o700 });
// Same-filesystem staging lets link() publish without ever overwriting an existing backup.
const staged = await mkdtemp(resolve(dirname(target), ".xboard-backup-"));
const sql = resolve(staged, "database.sql");
const raw = resolve(staged, "database.raw.sql");
try {
  await run([
    "bun",
    "x",
    "wrangler",
    "d1",
    "export",
    "DB",
    ...flags,
    "--config",
    apiConfig,
    "--output",
    raw,
  ]);
  await chmod(raw, 0o600);
  if (!(await stat(raw)).size)
    throw new Error("D1 export produced an empty backup");
  const statements = await normalizeExport(raw, sql);
  const bytes = (await stat(sql)).size;
  if (!bytes) throw new Error("D1 export produced an empty backup");
  const hasher = createHash("sha256");
  for await (const chunk of createReadStream(sql)) hasher.update(chunk);
  const digest = hasher.digest("hex");
  const metadata = resolve(staged, "metadata.json");
  const file = await open(metadata, "wx", 0o600);
  try {
    await file.writeFile(
      JSON.stringify(
        {
          version: 1,
          format: BACKUP_FORMAT,
          statements,
          created_at: new Date().toISOString(),
          scope: scope.slice(2),
          database_name: config.api.d1_databases.find(
            (db) => db.binding === "DB",
          )!.database_name,
          bytes,
          sha256: digest,
        },
        null,
        2,
      ) + "\n",
    );
  } finally {
    await file.close();
  }
  await link(metadata, `${target}.json`);
  try {
    await link(sql, target);
  } catch (error) {
    await rm(`${target}.json`);
    throw error;
  }
  console.log(
    `D1 ${scope.slice(2)} export saved with SHA-256 metadata. Keep both files encrypted and outside version control. Restore into an isolated database before relying on this backup.`,
  );
} finally {
  await rm(staged, { recursive: true, force: true });
}
