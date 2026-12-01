import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { root } from "./common";

export interface ProcessGroup {
  child: ChildProcess;
  exited: Promise<number>;
}
export function startGroup(command: string[], cwd = root): ProcessGroup {
  const executable = command[0];
  if (!executable) throw new Error("Cannot start an empty command");
  const child = spawn(executable, command.slice(1), {
    cwd,
    stdio: "inherit",
    detached: process.platform !== "win32",
  });
  const exited = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
  return { child, exited };
}

function signal(group: ProcessGroup, signal: NodeJS.Signals): void {
  if (!group.child.pid) return;
  try {
    // Wrangler and Bun/Vite launch descendants; stop their complete process groups.
    if (process.platform === "win32") group.child.kill(signal);
    else process.kill(-group.child.pid, signal);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH"))
      throw error;
  }
}

export async function stopGroups(groups: ProcessGroup[]): Promise<void> {
  for (const group of groups) signal(group, "SIGTERM");
  const timer = setTimeout(() => {
    for (const group of groups) signal(group, "SIGKILL");
  }, 3000);
  try {
    await Promise.allSettled(groups.map((group) => group.exited));
  } finally {
    clearTimeout(timer);
    // A launcher may have exited before a descendant; do not leave that service behind.
    for (const group of groups) signal(group, "SIGKILL");
  }
}
