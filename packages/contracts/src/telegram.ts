import { z } from "./validation";

function httpsAddress(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password
      ? url
      : null;
  } catch {
    return null;
  }
}

export const telegramConfigInput = z.strictObject({
  telegram_bot_enable: z.boolean(),
  telegram_bot_token: z
    .string()
    .max(145)
    .refine(
      (value) => !value || /^[1-9]\d{0,15}:[A-Za-z0-9_-]{20,128}$/.test(value),
      "机器人令牌格式无效",
    )
    .optional(),
  telegram_webhook_url: z
    .string()
    .max(2048)
    .refine((value) => {
      if (!value) return true;
      const url = httpsAddress(value);
      return !!url && !url.search && !url.hash;
    }, "请填写不含查询参数的 HTTPS 基础地址"),
  telegram_discuss_link: z
    .string()
    .max(2048)
    .refine((value) => {
      if (!value) return true;
      const url = httpsAddress(value);
      return url?.hostname === "t.me" && !url.port && url.pathname.length > 1;
    }, "请填写有效的 https://t.me/ 群组链接"),
  revision: z.number().int().nonnegative(),
});

export interface TelegramConfig {
  telegram_bot_enable: boolean;
  telegram_webhook_url: string;
  telegram_discuss_link: string;
  has_token: boolean;
  webhook_registered: boolean;
  username: string;
  revision: number;
}

export interface TelegramUserConfig {
  is_telegram: 0 | 1;
  telegram_discuss_link: string;
}
