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
};

export const siteBrandingInput = z.object(siteBrandingFields);
