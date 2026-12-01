export async function seedSite(db, site = {}) {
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
