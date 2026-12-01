import { Hono } from "hono";
import { appConfigInput, type AppConfig } from "@xboard/contracts";
import type { AppEnv, Env } from "../env";
import { ApiError, body, db, digest } from "../lib";
import { registrationPolicy } from "./registration";
import { verificationRequired } from "./mail";

export async function appConfiguration(
  env: Env,
  appUrl: string,
): Promise<AppConfig> {
  const row = await db(env).first<{ value: string }>(
    "SELECT value FROM v2_settings WHERE key='client_app'",
  );
  return row
    ? appConfigInput.parse(JSON.parse(row.value))
    : {
        revision: 1,
        app_name: "Xboard Edge",
        app_description: "",
        app_url: appUrl.startsWith("https://") ? appUrl : "",
        logo: "",
        tos_url: "",
        privacy_policy_url: "",
        windows: { version: "", download_url: "" },
        macos: { version: "", download_url: "" },
        android: { version: "", download_url: "" },
      };
}
export const appConfigAdminRoutes = new Hono<AppEnv>();
appConfigAdminRoutes.get("/app/fetch", async (c) =>
  c.json({ data: await appConfiguration(c.env, c.get("site").app_url) }),
);
appConfigAdminRoutes.post("/app/save", async (c) => {
  const input = await body(c, appConfigInput),
    d = db(c.env),
    value = { ...input, revision: input.revision + 1 };
  const result = await d.batch([
    d.statement(
      `INSERT INTO v2_settings(key,value) SELECT 'client_app',? WHERE ?=1 OR EXISTS(SELECT 1 FROM v2_settings WHERE key='client_app')
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=unixepoch() WHERE json_extract(v2_settings.value,'$.revision')=?`,
      [JSON.stringify(value), input.revision, input.revision],
    ),
    d.statement(
      "INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,'app.save','client',? WHERE changes()>0",
      [c.get("user").id, JSON.stringify({ revision: value.revision })],
    ),
  ]);
  if (!result[0]?.meta.changes)
    throw new ApiError(409, "客户端配置已修改，请刷新后重试");
  return c.json({ data: value });
});

export const appClientRoutes = new Hono<AppEnv>();
appClientRoutes.use("*", async (c, next) => {
  const token = c.req.query("token");
  if (
    !token ||
    !/^[a-f0-9]{32,64}$/i.test(token) ||
    !(await db(c.env).first(
      "SELECT id FROM v2_user WHERE token=? AND banned=0",
      [token],
    ))
  )
    throw new ApiError(403, "订阅令牌无效");
  await next();
});
appClientRoutes.get("/app/getConfig", async (c) => {
  const config = await appConfiguration(c.env, c.get("site").app_url),
    registration = await registrationPolicy(c.env);
  const result = {
    app_info: {
      app_name: config.app_name,
      app_description: config.app_description,
      app_url: config.app_url,
      logo: config.logo,
    },
    features: {
      enable_register: registration.registration_open,
      enable_traffic_log: true,
      enable_knowledge_base: true,
      enable_announcements: true,
      enable_renewal_codes: true,
    },
    business_rules: {
      min_password_length: 12,
      max_login_attempts: 10,
      traffic_warning_threshold: 0.8,
      subscription_reminder_days: [1],
    },
    security_config: {
      tos_url: config.tos_url,
      privacy_policy_url: config.privacy_policy_url,
      is_email_verify: +(await verificationRequired(c.env)),
      email_whitelist_suffix: +registration.email_whitelist_enable,
    },
    revision: config.revision,
  };
  return c.json({
    data: { ...result, config_hash: await digest(JSON.stringify(result)) },
  });
});
appClientRoutes.get("/app/getVersion", async (c) => {
  const config = await appConfiguration(c.env, c.get("site").app_url),
    ua = c.req.header("user-agent") ?? "";
  const value = /(?:tidalab|tunnelab)\/4\.0\.0/i.test(ua)
    ? ua.includes("Win64")
      ? config.windows
      : config.macos
    : {
        windows_version: config.windows.version,
        windows_download_url: config.windows.download_url,
        macos_version: config.macos.version,
        macos_download_url: config.macos.download_url,
        android_version: config.android.version,
        android_download_url: config.android.download_url,
      };
  return c.json({ data: value });
});
