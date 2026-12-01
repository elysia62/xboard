import { z } from "./validation";

// Keep push below the existing 180-second online/device validity window.
// Pull governs how soon nodes learn entitlement changes, so its cost has a latency tradeoff.
export const DEFAULT_NODE_INTERVAL_SECONDS = 120;
export const serverPushInterval = z.number().int().min(30).max(120);
export const serverPullInterval = z.number().int().min(30).max(3600);
export const nodeIntervalSettings = z.strictObject({
  server_push_interval: serverPushInterval.default(
    DEFAULT_NODE_INTERVAL_SECONDS,
  ),
  server_pull_interval: serverPullInterval.default(
    DEFAULT_NODE_INTERVAL_SECONDS,
  ),
});
export type NodeIntervalSettings = z.infer<typeof nodeIntervalSettings>;
