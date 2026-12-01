import { siteSettingsInput, type SiteSettings } from "@xboard/contracts";
import type { Env } from "../env";
import { db } from "../lib";

export async function siteSettings(env: Env): Promise<SiteSettings> {
  const row = await db(env).first<{ value: string }>(
    "SELECT value FROM v2_settings WHERE key='site'",
  );
  // Read from D1 per request: changing origins or the subscription path must not
  // keep accepting stale configuration in another isolate or KV cache.
  return siteSettingsInput.parse(row ? JSON.parse(row.value) : {});
}
