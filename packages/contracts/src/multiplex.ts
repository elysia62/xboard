import { z } from "./validation";

export const multiplexSettings = z
  .strictObject({
    enabled: z.boolean().default(false),
    protocol: z.enum(["smux", "yamux", "h2mux"]).default("yamux"),
    max_connections: z.number().int().min(0).max(1024).default(0),
    min_streams: z.number().int().min(0).max(65535).default(0),
    max_streams: z.number().int().min(0).max(65535).default(0),
    padding: z.boolean().default(false),
    brutal: z
      .strictObject({
        enabled: z.boolean().default(false),
        up_mbps: z.number().int().min(0).max(100000).default(0),
        down_mbps: z.number().int().min(0).max(100000).default(0),
      })
      .prefault({}),
  })
  .superRefine((m, ctx) => {
    const issue = (path: string[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    if (
      !m.enabled &&
      (m.protocol !== "yamux" ||
        m.max_connections ||
        m.min_streams ||
        m.max_streams ||
        m.padding ||
        m.brutal.enabled ||
        m.brutal.up_mbps ||
        m.brutal.down_mbps)
    )
      issue([], "关闭多路复用时请恢复默认参数");
    if (m.max_streams && (m.max_connections || m.min_streams))
      issue(["max_streams"], "最大流数不能与最大连接数或最小流数同时设置");
    if (m.min_streams && !m.max_connections)
      issue(["min_streams"], "设置最小流数时必须同时设置最大连接数");
    if (
      m.brutal.enabled &&
      (m.max_connections || m.min_streams || m.max_streams)
    )
      issue(["brutal"], "Brutal 使用单个复用连接，不能设置连接数或流数阈值");
    if (m.brutal.enabled && (!m.brutal.up_mbps || !m.brutal.down_mbps))
      issue(["brutal"], "启用 Brutal 时须填写正整数上下行带宽");
    if (!m.brutal.enabled && (m.brutal.up_mbps || m.brutal.down_mbps))
      issue(["brutal"], "关闭 Brutal 时请清空上下行带宽");
  });
export type MultiplexSettings = z.infer<typeof multiplexSettings>;

export function multiplexCombinationError(
  m: MultiplexSettings,
  protocol: string,
  transport: string,
  flow: string,
  encryption: boolean,
): string | undefined {
  if (!m.enabled) return;
  if (!["vmess", "vless", "trojan"].includes(protocol))
    return "通用多路复用仅支持 VMess、VLESS 和 Trojan";
  if (transport === "xhttp" || flow || encryption)
    return "通用多路复用暂不与 XHTTP、Vision 或 VLESS 新加密组合使用";
  if (m.brutal.enabled && transport !== "tcp")
    return "Brutal 当前仅支持 TCP 传输（可使用 TLS/Reality）";
}
