import { z } from "./validation";
import { subscriptionPath } from "./subscription-path";

const origin = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && url.origin === value;
    } catch {
      return false;
    }
  }, "请填写完整 HTTPS 域名，不含路径、查询参数或账号信息");

export const siteSettingsInput = z.strictObject({
  app_url: z.union([z.literal(""), origin]).default(""),
  api_url: z.union([z.literal(""), origin]).default(""),
  allowed_origins: z
    .array(origin)
    .max(16)
    .refine(
      (values) => new Set(values).size === values.length,
      "跨域来源不能重复",
    )
    .default([]),
  subscribe_path: z
    .string()
    .refine((value) => {
      try {
        subscriptionPath(value);
        return true;
      } catch {
        return false;
      }
    }, "订阅路径需为 1–32 位小写字母、数字、下划线或短横线，以字母开头且不能占用系统路径")
    .default("s"),
});

export type SiteSettings = z.infer<typeof siteSettingsInput>;

export function resolveSiteSettings(
  settings: SiteSettings,
  requestOrigin: string,
): SiteSettings {
  return {
    ...settings,
    app_url: settings.app_url || requestOrigin,
    api_url: settings.api_url || requestOrigin,
    // Same-origin administration must keep working after changing the canonical
    // address. Explicit entries only add trusted cross-origin frontends.
    allowed_origins: [
      ...new Set(
        [requestOrigin, settings.app_url, ...settings.allowed_origins].filter(
          Boolean,
        ),
      ),
    ],
  };
}
