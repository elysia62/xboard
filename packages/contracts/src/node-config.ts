import { z } from "./validation";
import { tlsDnsName } from "./advanced-tls";

const MAX_BYTES = 65536;
const forbiddenKeys = new Set(["__proto__", "constructor", "prototype"]);
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((v) => !/\p{Cc}/u.test(v), "不能包含控制字符");
const tag = text(64).regex(
  /^[A-Za-z0-9][A-Za-z0-9_.-]*$/,
  "出站标识仅支持字母、数字、点、横线和下划线",
);
const reservedTags = new Set(["direct", "block", "dns-out", "api"]);
const ip = z.union([z.ipv4(), z.ipv6()]);
const ipOrCidr = text(64).refine((value) => {
  const [address, prefix, rest] = value.split("/");
  if (!address || rest !== undefined) return false;
  const ipv4 = z.ipv4().safeParse(address).success;
  if (!ipv4 && !z.ipv6().safeParse(address).success) return false;
  return (
    prefix === undefined ||
    (/^(?:0|[1-9][0-9]{0,2})$/.test(prefix) &&
      Number(prefix) <= (ipv4 ? 32 : 128))
  );
}, "请输入有效 IP 地址或 CIDR");
const domain = tlsDnsName;
const domainOrIp = z.union([domain, ip]);
const domainWildcard = z
  .string()
  .max(255)
  .refine(
    (value) =>
      domain.safeParse(value.startsWith("*.") ? value.slice(2) : value).success,
    "请输入域名或单层通配域名",
  );
const port = z.number().int().min(1).max(65535);
const portSpec = (separator: ":" | "-") =>
  text(11).refine((value) => {
    const match = new RegExp(
      `^([1-9][0-9]{0,4})(?:${separator}([1-9][0-9]{0,4}))?$`,
    ).exec(value);
    return (
      !!match &&
      Number(match[1]) <= Number(match[2] ?? match[1]) &&
      Number(match[2] ?? match[1]) <= 65535
    );
  }, "端口或端口范围须位于 1–65535 且按升序填写");
const list = <T extends z.ZodType>(schema: T) =>
  z.array(schema).min(1).max(128);
const networks = list(z.enum(["tcp", "udp"]))
  .max(2)
  .refine((v) => new Set(v).size === v.length, "网络类型不能重复");
const singRoute = z
  .strictObject({
    outbound: tag,
    action: z.literal("route").optional(),
    domain: list(domain).optional(),
    domain_suffix: list(domain).optional(),
    ip_cidr: list(ipOrCidr).optional(),
    port: list(port).optional(),
    port_range: list(portSpec(":")).optional(),
    network: networks.optional(),
    source_ip_cidr: list(ipOrCidr).optional(),
  })
  .refine(
    (v) => Object.keys(v).some((key) => key !== "outbound" && key !== "action"),
    "路由须包含至少一种匹配条件",
  );
const xrayDomain = text(260).refine(
  (v) => domain.safeParse(v.replace(/^(?:full|domain):/, "")).success,
  "仅支持域名、full: 或 domain: 匹配",
);
const xrayRoute = z
  .strictObject({
    type: z.literal("field"),
    outboundTag: tag,
    domain: list(xrayDomain).optional(),
    ip: list(ipOrCidr).optional(),
    port: text(2048)
      .refine((v) => {
        const parts = v.split(",");
        return (
          parts.length <= 128 &&
          parts.every((part) => portSpec("-").safeParse(part).success)
        );
      }, "端口须为逗号分隔的 1–65535 端口或升序范围")
      .optional(),
    network: z.enum(["tcp", "udp", "tcp,udp", "udp,tcp"]).optional(),
    source: list(ipOrCidr).optional(),
  })
  .refine(
    (v) =>
      Object.keys(v).some((key) => key !== "type" && key !== "outboundTag"),
    "路由须包含至少一种匹配条件",
  );

// Only JSON shape, resource budgets and explicitly checked references are validated.
// The selected node kernel remains responsible for native outbound semantics.
function boundedJson(value: unknown): boolean {
  let visited = 0;
  const visit = (v: unknown, depth: number): boolean => {
    if (++visited > 8192 || depth > 8) return false;
    if (v === null || typeof v === "boolean") return true;
    if (typeof v === "string")
      return v.length <= MAX_BYTES && !v.includes("\0");
    if (typeof v === "number")
      return (
        Number.isFinite(v) && (!Number.isInteger(v) || Number.isSafeInteger(v))
      );
    if (Array.isArray(v))
      return v.length <= 256 && v.every((item) => visit(item, depth + 1));
    if (
      !v ||
      typeof v !== "object" ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(v))
    )
      return false;
    const entries = Object.entries(v);
    return (
      entries.length <= 128 &&
      entries.every(
        ([key, item]) =>
          key.length > 0 &&
          key.length <= 128 &&
          !/\p{Cc}/u.test(key) &&
          !forbiddenKeys.has(key) &&
          visit(item, depth + 1),
      )
    );
  };
  if (!visit(value, 0)) return false;
  return new TextEncoder().encode(JSON.stringify(value)).length <= MAX_BYTES;
}
const settings = z
  .record(z.string(), z.unknown())
  .refine((v) => Object.keys(v).length > 0, "出站 settings 不能为空");
const outbound = z.strictObject({
  tag,
  protocol: z.enum([
    "vmess",
    "vless",
    "trojan",
    "shadowsocks",
    "hysteria2",
    "tuic",
    "anytls",
    "naive",
    "socks",
    "http",
  ]),
  settings,
  proxy_tag: tag.optional(),
});
const absolutePath = text(4096).refine(
  (v) =>
    v.startsWith("/") &&
    !v.split("/").some((part) => part === "." || part === "..") &&
    !v.endsWith("/"),
  "证书路径须为无 . 或 .. 路径段的绝对文件路径",
);
const pem = (kind: "cert" | "key") =>
  z
    .string()
    .min(1)
    .max(32768)
    .refine((value) => {
      if (/[^\x20-\x7e\r\n]/.test(value)) return false;
      const blocks = value.trim().split(/(?<=-----)\r?\n(?=-----BEGIN )/);
      if (!blocks.length || blocks.length > (kind === "cert" ? 8 : 1))
        return false;
      return blocks.every((block) => {
        const match =
          /^-----BEGIN (CERTIFICATE|PRIVATE KEY|RSA PRIVATE KEY|EC PRIVATE KEY)-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END \1-----$/.exec(
            block,
          );
        if (!match || (kind === "cert") !== (match[1] === "CERTIFICATE"))
          return false;
        const body = match[2]!.replace(/\r?\n/g, "");
        return (
          /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
            body,
          ) && body.length >= 4
        );
      });
    }, "请输入完整 PEM 证书链或未加密私钥；配对与有效性由节点验证");
const acmeEmail = z.email().max(254);
const dnsEnv = z
  .strictObject({
    CLOUDFLARE_DNS_API_TOKEN: text(4096).optional(),
    CF_API_TOKEN: text(4096).optional(),
    CLOUDFLARE_API_TOKEN: text(4096).optional(),
  })
  .refine(
    (v) =>
      Object.values(v).length === 1 &&
      Object.values(v).every(
        (token) => typeof token === "string" && token.trim().length > 0,
      ),
    "Cloudflare DNS 验证须填写且仅填写一种受支持的 API Token",
  );
const certificate = z.discriminatedUnion("cert_mode", [
  z.strictObject({ cert_mode: z.literal("none") }),
  z.strictObject({ cert_mode: z.literal("self"), domain: domainOrIp }),
  z.strictObject({
    cert_mode: z.literal("file"),
    cert_file: absolutePath,
    key_file: absolutePath,
  }),
  z.strictObject({
    cert_mode: z.literal("content"),
    cert_content: pem("cert"),
    key_content: pem("key"),
  }),
  z.strictObject({
    cert_mode: z.literal("http"),
    domain,
    email: acmeEmail,
    http_port: port.default(80),
  }),
  z.strictObject({
    cert_mode: z.literal("dns"),
    domain: domainWildcard,
    email: acmeEmail,
    dns_provider: z.literal("cloudflare"),
    dns_env: dnsEnv,
  }),
]);
const shape = z
  .strictObject({
    kernel_type: z.enum(["", "singbox", "xray"]).default(""),
    custom_outbounds: z.array(outbound).max(64).default([]),
    custom_routes: z
      .array(z.record(z.string(), z.unknown()))
      .max(128)
      .default([]),
    cert_config: certificate.nullable().default(null),
  })
  .superRefine((v, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    if (!boundedJson(v))
      issue([], "节点配置须为最多 64 KiB、8 层深度的有界 JSON");
    if (!v.kernel_type && (v.custom_outbounds.length || v.custom_routes.length))
      issue(["kernel_type"], "自定义出站或路由需要声明匹配的节点内核");
    const tags = new Set<string>(),
      folded = new Set<string>();
    const edges = new Map<string, string>();
    for (const [index, o] of v.custom_outbounds.entries()) {
      const path = ["custom_outbounds", index];
      const lower = o.tag.toLowerCase();
      if (reservedTags.has(lower) || folded.has(lower))
        issue([...path, "tag"], "出站标识不能重复或使用内核保留名称");
      tags.add(o.tag);
      folded.add(lower);
      if (
        v.kernel_type === "xray" &&
        ["anytls", "tuic", "naive", "hysteria2"].includes(o.protocol)
      )
        issue([...path, "protocol"], "该出站协议不在 Xray 支持范围内");
      if (
        ["type", "tag", "protocol", "proxy_tag", "proxyTag"].some((key) =>
          Object.hasOwn(o.settings, key),
        )
      )
        issue([...path, "settings"], "settings 不能覆盖出站外壳字段");
      if (v.kernel_type === "singbox" && o.proxy_tag !== undefined)
        issue(
          [...path, "proxy_tag"],
          "Sing-box 链式出站须使用 settings.detour",
        );
      if (
        v.kernel_type === "xray" &&
        ["detour", "streamSettings", "mux"].some((key) =>
          Object.hasOwn(o.settings, key),
        )
      )
        issue(
          [...path, "settings"],
          "该 Xray 外壳不能表达 detour、streamSettings 或 mux",
        );
      if (v.kernel_type === "singbox" && Object.hasOwn(o.settings, "detour")) {
        if (!tag.safeParse(o.settings.detour).success)
          issue([...path, "settings", "detour"], "detour 须为有效出站标识");
        else edges.set(o.tag, o.settings.detour as string);
      } else if (o.proxy_tag) edges.set(o.tag, o.proxy_tag);
    }
    const available = (target: string) =>
      target === "direct" || target === "block" || tags.has(target);
    for (const [origin, target] of edges) {
      if (!available(target))
        issue(["custom_outbounds"], "链式出站引用不存在或大小写不匹配");
      const seen = new Set([origin]);
      let current: string | undefined = target;
      while (current !== undefined) {
        if (seen.has(current)) {
          issue(["custom_outbounds"], "链式出站不能形成循环");
          break;
        }
        seen.add(current);
        current = edges.get(current);
      }
    }
    for (const [index, rule] of v.custom_routes.entries()) {
      const parsed = (
        v.kernel_type === "singbox" ? singRoute : xrayRoute
      ).safeParse(rule);
      if (!parsed.success) {
        issue(
          ["custom_routes", index],
          "原生路由不符合所选内核的匹配字段、端口范围或目标合同",
        );
        continue;
      }
      const target =
        v.kernel_type === "singbox" ? rule.outbound : rule.outboundTag;
      if (typeof target !== "string" || !available(target))
        issue(["custom_routes", index], "路由目标不存在或大小写不匹配");
    }
  });
export const nodeConfigSettings = z
  .unknown()
  .refine(boundedJson, "节点配置须为最多 64 KiB、8 层深度的有界 JSON")
  .pipe(shape);
export type NodeConfigSettings = z.infer<typeof nodeConfigSettings>;

export function nodeConfigCombinationError(
  node: NodeConfigSettings,
  options: {
    type: string;
    tlsEnabled: boolean;
    reality: boolean;
    multiplex: boolean;
    transport: string;
    encryption: boolean;
  },
): string | undefined {
  const cert = node.cert_config;
  if (
    cert &&
    cert.cert_mode !== "none" &&
    (!options.tlsEnabled || options.reality)
  )
    return "证书管理仅适用于已启用普通 TLS 的节点，不能与明文或 Reality 组合";
  if (cert?.cert_mode === "none" && options.tlsEnabled && !options.reality)
    return "启用普通 TLS 时不能显式禁用证书";
  if (
    node.kernel_type === "xray" &&
    ["anytls", "tuic", "naive", "socks", "http"].includes(options.type)
  )
    return "当前 Xboard-node 的 Xray 内核未声明支持此入站协议";
  if (node.kernel_type === "xray" && options.multiplex)
    return "Sing-box multiplex 不能与 Xray 内核声明组合";
  if (
    node.kernel_type === "singbox" &&
    options.type === "socks" &&
    options.tlsEnabled
  )
    return "当前 Xboard-node 的 Sing-box SOCKS5 入站只支持明文";
  if (
    node.kernel_type === "singbox" &&
    (options.transport === "xhttp" || options.encryption)
  )
    return "当前 Sing-box 节点内核不支持 XHTTP 或 VLESS 新加密";
}
