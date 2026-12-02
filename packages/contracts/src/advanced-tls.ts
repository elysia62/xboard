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

export const VLESS_CONFIG_MAX_LENGTH = 16384;
export const VLESS_MAX_KEYS = 8;
export const vlessKeyTypes = ["x25519", "mlkem768"] as const;
export type VlessKeyType = (typeof vlessKeyTypes)[number];

export function vlessKeyType(
  key: string,
  side: "client" | "server",
): VlessKeyType | null {
  // A canonical 32-byte X25519 key ends in a digit with two zero bits.
  if (key.length === 43 && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(key))
    return /^A{43}$/.test(key) ? null : "x25519";
  if (side === "server")
    return key.length === 86 && /^[A-Za-z0-9_-]{85}[AQgw]$/.test(key)
      ? "mlkem768"
      : null;
  if (
    key.length !== 1579 ||
    !/^[A-Za-z0-9_-]{1578}[AEIMQUYcgkosw048]$/.test(key)
  )
    return null;
  // FIPS 203's encapsulation-key modulus check. The last 32 bytes contain rho.
  const decoded = atob(key.replaceAll("-", "+").replaceAll("_", "/") + "=");
  for (let i = 0; i < 1152; i += 3) {
    const middle = decoded.charCodeAt(i + 1);
    if (
      (decoded.charCodeAt(i) | ((middle & 15) << 8)) >= 3329 ||
      ((middle >> 4) | (decoded.charCodeAt(i + 2) << 4)) >= 3329
    )
      return null;
  }
  return "mlkem768";
}

/** Split off the ordered authentication keys while preserving each side's padding verbatim. */
export function parseVlessConfig(value: string, side: "client" | "server") {
  if (value.length > VLESS_CONFIG_MAX_LENGTH || /[^\x21-\x7e]/u.test(value))
    return null;
  const parts = value.split(".");
  const [method, appearance, resumption] = parts;
  if (
    method !== "mlkem768x25519plus" ||
    !["native", "xorpub", "random"].includes(appearance ?? "")
  )
    return null;
  if (side === "client") {
    if (resumption !== "0rtt" && resumption !== "1rtt") return null;
  } else {
    const seconds = /^(\d{1,5})(?:-(\d{1,5}))?s$/.exec(resumption ?? "");
    if (!seconds) return null;
    const min = Number(seconds[1]),
      max = Number(seconds[2] ?? seconds[1]);
    if (min > max || max > 86400) return null;
  }

  let start = 3;
  let totalLength = 0;
  while (start < parts.length && parts[start]!.length < 20) {
    const index = start - 3;
    const triple = /^(\d{1,3})-(\d{1,5})-(\d{1,5})$/.exec(parts[start]!);
    if (index >= 16 || !triple) return null;
    const probability = Number(triple[1]),
      min = Number(triple[2]),
      max = Number(triple[3]);
    if (probability > 100 || min > max) return null;
    if (index === 0 && (probability !== 100 || min < 35)) return null;
    if (index % 2 === 0) {
      totalLength += max;
      if (totalLength > 65553) return null;
    } else if (max > 60000) return null;
    start++;
  }
  const keys = parts.slice(start);
  if (keys.length < 1 || keys.length > VLESS_MAX_KEYS) return null;
  const keyTypes: VlessKeyType[] = [];
  for (const key of keys) {
    const type = vlessKeyType(key, side);
    if (!type) return null;
    keyTypes.push(type);
  }
  return { prefix: parts.slice(0, start).join("."), keys, keyTypes };
}

// Rust WASM derives every public point and verifies pair order before any write.
export const vlessEncryption = z
  .string()
  .refine(
    (value) => parseVlessConfig(value, "client") !== null,
    "VLESS 客户端配置须包含有效的握手模式、可选填充和 1–8 个有序的 X25519 或 ML-KEM-768 公钥",
  );
export const vlessDecryption = z
  .string()
  .refine(
    (value) => parseVlessConfig(value, "server") !== null,
    "VLESS 服务端配置须包含 0–86400 秒票据有效期、可选填充和 1–8 个有序的 X25519 私钥或 ML-KEM-768 种子",
  );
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
