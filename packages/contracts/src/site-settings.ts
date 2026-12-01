import { z } from "./validation";
import { subscriptionPath } from "./subscription-path";

export const siteSettingsInput = z.strictObject({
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
export interface ResolvedSiteSettings extends SiteSettings {
  app_url: string;
  api_url: string;
  allowed_origins: string[];
}

/** The served Worker URL is the only authority; never use forwarded host headers. */
export function resolveSiteSettings(
  settings: SiteSettings,
  requestOrigin: string,
): ResolvedSiteSettings {
  return {
    ...settings,
    app_url: requestOrigin,
    api_url: requestOrigin,
    allowed_origins: [requestOrigin],
  };
}
