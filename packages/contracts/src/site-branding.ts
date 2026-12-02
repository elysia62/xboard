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

const siteDescription = z.string().trim().max(500);

export const siteBrandingFields = {
  logo: publicLink.optional(),
  site_description: siteDescription.optional(),
};

export const siteBrandingInput = z.object({
  logo: publicLink.default(""),
  site_description: siteDescription.default(""),
});
