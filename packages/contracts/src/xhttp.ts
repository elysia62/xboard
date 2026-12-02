import { z } from "./validation";

// Keep Xray's field names so imports and exported URI extra have one meaning.
// Accept numeric input, but persist ranges as strings for both native clients.
export const xhttpRange = (min: number, max: number) =>
  z
    .union([z.number().int().min(min).max(max), z.string().max(24)])
    .refine((value) => {
      if (typeof value === "number") return true;
      if (!/^(?:0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*))?$/.test(value))
        return false;
      const [start, end = start] = value.split("-").map(Number);
      return start! >= min && end! >= start! && end! <= max;
    }, `须为 ${min}–${max} 内的整数或有序范围（例如 100-200）`)
    .transform(String);

const reservedHeaders = new Set([
  "host",
  "connection",
  "proxy-connection",
  "keep-alive",
  "content-length",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "cookie",
  "content-type",
  "accept-encoding",
  "x-padding",
  "referer",
  "__proto__",
  "x-session",
  "x-seq",
]);
const headerRecord = z
  .record(
    z
      .string()
      .min(1)
      .max(64)
      .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),
    z
      .string()
      .max(512)
      .regex(/^[\x20-\x7e]*$/),
  )
  .superRefine((value, ctx) => {
    const keys = Object.keys(value);
    if (
      keys.length > 16 ||
      keys.reduce((n, key) => n + key.length + value[key]!.length, 0) > 4096
    )
      ctx.addIssue({
        code: "custom",
        message: "请求头最多 16 个，名称与值合计不得超过 4096 字节",
      });
    const seen = new Set<string>();
    for (const key of keys) {
      const lower = key.toLowerCase();
      if (reservedHeaders.has(lower) || seen.has(lower))
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: "不允许重复大小写或覆盖 XHTTP / HTTP 保留请求头",
        });
      seen.add(lower);
    }
  });

// Zod records omit this raw key before key validation; reject it before parsing.
export const xhttpHeaders = z.preprocess((value, ctx) => {
  if (value && typeof value === "object" && Object.hasOwn(value, "__proto__"))
    ctx.addIssue({ code: "custom", message: "不允许使用 __proto__ 请求头" });
  return value;
}, headerRecord);

// Parent refinements also run after recoverable child issues; failed numeric
// inputs have not passed the string transform yet and must not throw here.
const upper = (value: unknown) =>
  typeof value === "string" ? Number(value.split("-").at(-1)) : 0;
const padding = xhttpRange(0, 8192).refine(
  (value) => !value.startsWith("0-") || value === "0-0",
  "Xray 不支持以 0 开始的非零填充范围；0 表示使用默认填充",
);
export const xhttpXmux = z
  .strictObject({
    maxConcurrency: xhttpRange(0, 1024).optional(),
    maxConnections: xhttpRange(0, 1024).optional(),
    cMaxReuseTimes: xhttpRange(0, 1_000_000).optional(),
    hMaxRequestTimes: xhttpRange(0, 1_000_000).optional(),
    hMaxReusableSecs: xhttpRange(0, 86400).optional(),
    hKeepAlivePeriod: z.number().int().min(-1).max(3600).optional(),
  })
  .superRefine((value, ctx) => {
    if (upper(value.maxConcurrency) > 0 && upper(value.maxConnections) > 0)
      ctx.addIssue({
        code: "custom",
        message: "maxConcurrency 与 maxConnections 不能同时启用",
      });
  });

const extraFields = {
  headers: xhttpHeaders.optional(),
  xPaddingBytes: padding.optional(),
  noGRPCHeader: z.boolean().optional(),
  noSSEHeader: z.boolean().optional(),
  scMaxEachPostBytes: xhttpRange(1, 4 * 1024 * 1024).optional(),
  scMinPostsIntervalMs: xhttpRange(1, 60000).optional(),
  scMaxBufferedPosts: z.number().int().min(1).max(1024).optional(),
  scStreamUpServerSecs: xhttpRange(1, 3600).optional(),
  xmux: xhttpXmux.optional(),
};

const address = z
  .string()
  .min(1)
  .max(253)
  .refine((value) => {
    if (z.ipv4().safeParse(value).success || z.ipv6().safeParse(value).success)
      return true;
    return (
      /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(
        value,
      ) && !/^[0-9.]+$/.test(value)
    );
  }, "请输入 ASCII 域名或 IP，不要包含端口、URL、空白或 IPv6 方括号");

const downloadTls = z
  .strictObject({
    serverName: address,
    // Xray 26.11.9 removed allowInsecure=true; do not emit unusable download TLS.
    allowInsecure: z.literal(false).default(false),
    alpn: z
      .array(z.enum(["h2", "http/1.1"]))
      .max(2)
      .refine((value) => new Set(value).size === value.length, "ALPN 不能重复")
      .default([]),
    fingerprint: z
      .enum([
        "",
        "chrome",
        "firefox",
        "safari",
        "ios",
        "qq",
        "edge",
        "random",
        "unsafe",
      ])
      .default(""),
  })
  .superRefine((value, ctx) => {
    // Xray's browser fingerprint can advertise h2 even when only HTTP/1.1 is
    // requested; its "unsafe" value means Go TLS, not disabling certificate checks.
    if (
      value.alpn.length === 1 &&
      value.alpn[0] === "http/1.1" &&
      value.fingerprint !== "unsafe"
    )
      ctx.addIssue({
        code: "custom",
        path: ["fingerprint"],
        message:
          "仅 HTTP/1.1 的下载 TLS 须使用 fingerprint: unsafe（标准 Go TLS，仍验证证书）",
      });
  });

const downloadHttp = z.strictObject({
  path: z
    .string()
    .max(1024)
    .refine(
      (value) =>
        value.startsWith("/") &&
        !/[\s\p{Cc}\p{Cs}#]/u.test(value) &&
        new TextEncoder().encode(value).length <= 2048,
      "路径必须以 / 开头，不含空白、控制字符或片段，且不超过 2048 字节",
    ),
  host: z
    .string()
    .max(253)
    .refine(
      (value) =>
        !/[\s\p{Cc}\p{Cs},\\/=?#@;]/u.test(value) &&
        new TextEncoder().encode(value).length <= 253,
      "Host 仅接受主机名或 IP 与可选端口",
    )
    .default(""),
  headers: xhttpHeaders.optional(),
  xPaddingBytes: padding.optional(),
  noGRPCHeader: z.boolean().optional(),
  xmux: xhttpXmux.optional(),
});

export const xhttpDownloadSettings = z
  .strictObject({
    address,
    port: z.number().int().min(1).max(65535),
    network: z.literal("xhttp"),
    security: z.enum(["none", "tls"]),
    tlsSettings: downloadTls.optional(),
    xhttpSettings: downloadHttp,
  })
  .superRefine((value, ctx) => {
    if (value.security === "tls" ? !value.tlsSettings : !!value.tlsSettings)
      ctx.addIssue({
        code: "custom",
        path: ["tlsSettings"],
        message:
          "TLS 下载连接须显式配置 tlsSettings；明文连接不得携带 TLS 配置",
      });
  });

export const xhttpExtraSettings = z
  .strictObject({
    ...extraFields,
    downloadSettings: xhttpDownloadSettings.optional(),
  })
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= 16384,
    "XHTTP extra 不得超过 16 KiB",
  );

export type XhttpExtra = z.infer<typeof xhttpExtraSettings>;
