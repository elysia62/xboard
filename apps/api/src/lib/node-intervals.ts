import { nodeIntervalSettings } from "@xboard/contracts";
import type { Env } from "../env";
import { settings } from "../lib";

export function intervalSettings(value: Record<string, unknown>) {
  return nodeIntervalSettings.parse({
    server_push_interval: value.server_push_interval,
    server_pull_interval: value.server_pull_interval,
  });
}

export async function nodeIntervals(env: Env) {
  const value = intervalSettings(await settings(env));
  return {
    push_interval: value.server_push_interval,
    pull_interval: value.server_pull_interval,
  };
}
