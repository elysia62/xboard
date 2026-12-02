import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";

export const root = fileURLToPath(new URL("..", import.meta.url));
export const apiConfig = resolve(root, "apps/api/wrangler.jsonc");
export const schemaPath = resolve(
  root,
  "packages/database/migrations/0001_schema.sql",
);

export async function run(
  command: string[],
  cwd = root,
  env = process.env,
): Promise<void> {
  // Resolve the repository's pinned CLI even when deploying from an isolated snapshot.
  const resolved =
    command[0] === "bun" && command[1] === "x" && command[2] === "wrangler"
      ? [resolve(root, "node_modules/.bin/wrangler"), ...command.slice(3)]
      : command;
  const child = Bun.spawn(resolved, {
    cwd,
    stdout: "inherit",
    stderr: "inherit",
    env,
  });
  const exit = await child.exited;
  if (exit !== 0)
    throw new Error(`${command[0]} ${command[1] ?? ""} failed (exit ${exit})`);
}

export async function files(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = resolve(directory, entry.name);
      if (entry.isSymbolicLink())
        throw new Error(
          `Build input/output must not contain symlinks: ${path}`,
        );
      return entry.isDirectory() ? files(path) : [path];
    }),
  );
  return nested.flat().sort();
}

export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return false;
    throw error;
  }
}

// Keep the previous successful output if a build fails before this commit point.
export async function replaceDirectory(
  staged: string,
  target: string,
): Promise<void> {
  const previous = `${target}.previous-${crypto.randomUUID()}`;
  const hadPrevious = await exists(target);
  if (hadPrevious) await rename(target, previous);
  try {
    await rename(staged, target);
  } catch (error) {
    if (hadPrevious) await rename(previous, target);
    throw error;
  }
  if (hadPrevious) await rm(previous, { recursive: true, force: true });
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(resolve(path, ".."), { recursive: true });
  const staged = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(staged, JSON.stringify(value, null, 2) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    await rename(staged, path);
  } finally {
    await rm(staged, { force: true });
  }
}

export function quoteSql(value: string): string {
  return "'" + value.replaceAll("'", "''") + "'";
}

export function isPlaceholder(value: string): boolean {
  return /example\.(com|net|org)|replace[-_ ]|your[-_ ]|^0{8}-/i.test(value);
}

export function databaseScope(args: string[]): {
  scope: "--local" | "--remote";
  flags: string[];
} {
  const [scope, ...remaining] = args;
  if (scope !== "--local" && scope !== "--remote")
    throw new Error("Choose --local or --remote explicitly");
  if (
    remaining.length &&
    (scope !== "--local" ||
      remaining.length !== 2 ||
      remaining[0] !== "--persist-to" ||
      !remaining[1] ||
      remaining[1].startsWith("--"))
  ) {
    throw new Error(
      "Only --local accepts an optional --persist-to <directory>",
    );
  }
  return {
    scope,
    flags: [
      scope,
      ...(remaining.length ? ["--persist-to", resolve(remaining[1]!)] : []),
    ],
  };
}
