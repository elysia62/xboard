import { z } from "zod";

// Canonical BCP 47 tags make zh-cn and zh-CN address the same catalog.
export const knowledgeLanguage = z
  .string()
  .trim()
  .min(2)
  .max(35)
  .regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/)
  .transform((value, ctx) => {
    try {
      return Intl.getCanonicalLocales(value)[0]!;
    } catch {
      ctx.addIssue({ code: "custom", message: "无效的语言标签" });
      return z.NEVER;
    }
  });
