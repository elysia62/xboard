import { z } from "./validation";

export const noticeImageUrl = z
  .string()
  .max(2048)
  .refine((value) => {
    if (value === "") return true;
    if (
      /[\s\p{Cc}\p{Cs}\\]/u.test(value) ||
      /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(value)
    )
      return false;
    try {
      const url = new URL(value);
      return (
        /^https:\/\//i.test(value) &&
        url.protocol === "https:" &&
        !!url.hostname &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  }, "图片须为 HTTPS 地址，不含账号、密码、空白或控制字符");

export const noticeTags = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(32)
      .refine(
        (value) => !/[\p{Cc}\p{Cs}]/u.test(value),
        "标签不能包含控制字符",
      ),
  )
  .max(10)
  .transform((value) => [...new Set(value)]);
