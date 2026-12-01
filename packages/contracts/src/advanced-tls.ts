import { z } from "./validation";

// DNS names are ASCII A-labels; IPs, URLs and wildcard names have different TLS semantics.
export const tlsDnsName = z
  .string()
  .max(253)
  .regex(
    /^(?=.{1,253}$)(?![0-9.]+$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/,
    "请输入有效的 ASCII 域名（国际域名请使用 Punycode）",
  );
const pemText = z
  .string()
  .trim()
  .max(16384)
  .refine(
    (value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value),
    "密钥与配置不能包含控制字符",
  );
export const echPrivateKey = pemText.default("");
// This path belongs to the remote node and is never part of a public subscription.
export const echKeyPath = z
  .string()
  .max(4096)
  .refine(
    (value) =>
      value === "" ||
      (value.startsWith("/") &&
        !value.endsWith("/") &&
        !/[\p{Cc}\p{Cs}]/u.test(value) &&
        !value.split("/").some((part) => part === "." || part === "..")),
    "ECH 密钥路径须为无 . 或 .. 路径段的绝对文件路径",
  )
  .default("");
export const echSettings = z
  .strictObject({
    enabled: z.boolean().default(false),
    config: pemText.default(""),
    query_server_name: z.union([z.literal(""), tlsDnsName]).default(""),
  })
  .superRefine((value, ctx) => {
    if (!value.enabled && (value.config || value.query_server_name))
      ctx.addIssue({
        code: "custom",
        message: "关闭 ECH 时请清空配置与查询域名",
      });
  });

// Full binary parsing and key-pair checks run in Rust WASM before any write.
export const vlessEncryption = z
  .string()
  .max(256)
  .regex(
    /^mlkem768x25519plus\.(native|xorpub|random)\.(0rtt|1rtt)\.[A-Za-z0-9_-]{43}$/,
    "VLESS 加密仅支持单个 X25519 认证公钥的标准配置",
  );
export const vlessDecryption = z
  .string()
  .max(256)
  .regex(
    /^mlkem768x25519plus\.(native|xorpub|random)\.([0-9]{1,5})(?:-([0-9]{1,5}))?s\.[A-Za-z0-9_-]{43}$/,
    "VLESS 解密仅支持单个 X25519 私钥与 0–86400 秒票据有效期",
  )
  .refine((value) => {
    const match = /\.([0-9]+)(?:-([0-9]+))?s\./.exec(value);
    if (!match) return false;
    const min = Number(match[1]),
      max = Number(match[2] ?? match[1]);
    return min <= max && max <= 86400;
  }, "VLESS 票据有效期须为有序的 0–86400 秒");
export const encryptionSettings = z
  .strictObject({
    enabled: z.boolean().default(false),
    encryption: z.union([z.literal(""), vlessEncryption]).default(""),
    decryption: z.union([z.literal(""), vlessDecryption]).default(""),
  })
  .superRefine((value, ctx) => {
    if (
      value.enabled
        ? !value.encryption || !value.decryption
        : value.encryption || value.decryption
    )
      ctx.addIssue({
        code: "custom",
        message: value.enabled
          ? "启用 VLESS 加密需要配对的加密与解密配置"
          : "关闭 VLESS 加密时请清空加密与解密配置",
      });
  });
