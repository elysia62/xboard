import { z } from "./validation";

const publicLink = z.union([
  z.literal(""),
  z
    .url()
    .max(2048)
    .refine((value) => {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password;
    }, "请使用不含用户名密码的 HTTPS 链接"),
]);

export const siteBrandingFields = {
  logo: publicLink.default(""),
  telegram_url: publicLink
    .refine((value) => {
      if (!value) return true;
      const url = new URL(value);
      return url.hostname === "t.me" && url.pathname.length > 1;
    }, "请填写有效的 https://t.me/ 群组链接")
    .default(""),
};

export const siteBrandingInput = z.object(siteBrandingFields);
