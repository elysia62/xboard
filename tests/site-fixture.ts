import type { TestDatabase } from "./test-types.ts";
import type { SiteSettings } from "@xboard/contracts";

export async function seedSite(
  db: TestDatabase,
  site: Partial<SiteSettings> = {},
) {
  await db
    .prepare(
      "INSERT INTO v2_settings(key,value) VALUES('site',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=unixepoch()",
    )
    .bind(
      JSON.stringify({
        subscribe_path: "s",
        ...site,
      }),
    )
    .run();
}
