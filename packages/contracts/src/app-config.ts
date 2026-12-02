import { z } from "./validation";

const https = z.union([
  z.literal(""),
  z
    .url()
    .max(2048)
    .refine((value) => {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password;
    }, "请使用不含用户名密码的 HTTPS 链接"),
]);
const release = z.strictObject({
  version: z
    .string()
    .max(50)
    .regex(/^[\w.+-]*$/),
  download_url: https,
});
export const appConfigInput = z.strictObject({
  revision: z.number().int().min(1),
  app_name: z.string().trim().min(1).max(100),
  app_description: z.string().trim().max(500),
  logo: https,
  tos_url: https,
  privacy_policy_url: https,
  windows: release,
  macos: release,
  android: release,
});
export type AppConfig = z.infer<typeof appConfigInput>;
