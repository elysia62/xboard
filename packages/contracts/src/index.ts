import { templateFormat, type TemplateFormat } from "./template-native";
export * from "./telegram";
import { z } from "./validation";
import { nodeOperationFields } from "./node-operations";
import { xhttpExtraSettings } from "./xhttp";
import { sip003Settings } from "./sip003";
import { hysteriaPorts } from "./hysteria2";
import { multiplexSettings, multiplexCombinationError } from "./multiplex";
import { nodeConfigSettings, nodeConfigCombinationError } from "./node-config";
export * from "./node-config";
export { multiplexSettings, type MultiplexSettings } from "./multiplex";
export { normalizeHysteriaPorts } from "./hysteria2";
import {
  echSettings,
  echPrivateKey,
  echKeyPath,
  encryptionSettings,
  tlsDnsName,
} from "./advanced-tls";
export * from "./advanced-tls";
export * from "./xhttp";
export * from "./sip003";
export * from "./notices";
export * from "./node-operations";
export * from "./node-intervals";
export * from "./app-config";
export * from "./template-native";
export * from "./subscription-path";
export * from "./site-settings";
export * from "./site-branding";

export const id = z.number().int().positive().max(2147483647);
export const serverGroupName = z
  .string()
  .min(2, "组名至少需要2个字符")
  .max(50, "组名不能超过50个字符")
  .regex(
    /^[a-zA-Z0-9\u4e00-\u9fa5_-]+$/,
    "组名只能包含字母、数字、中文、下划线和连字符",
  );
export const serverCode = z
  .string()
  .trim()
  .max(255)
  .refine((s) => !s.includes("\0"), "节点标识不能包含空字符");
export const safeInt = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const protocol = z.enum([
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
]);
export const format = z.enum([
  "clash",
  "clashmeta",
  "sing_box",
  "surge",
  "quantumult_x",
  "base64",
  "loon",
  "stash",
  "surfboard",
  "shadowrocket",
  "shadowsocks",
]);
export const resetPolicy = z.enum([
  "monthly",
  "never",
  "first_day_month",
  "first_day_year",
  "yearly",
]);
export const planResetPolicy = resetPolicy.or(z.literal("inherit"));
export const clean = (max: number) =>
  z
    .string()
    .max(max)
    .refine((s) => !/\p{Cc}/u.test(s), "Control characters are not allowed");
export const emailAddress = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email().max(254));
export const authInput = z.strictObject({
  email: emailAddress,
  password: z.string().min(12).max(128),
});
export const x25519Key = z.string().refine((value) => {
  if (value === "") return true;
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return false;
  try {
    return (
      btoa(atob(value.replaceAll("-", "+").replaceAll("_", "/") + "="))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "") === value
    );
  } catch {
    return false;
  }
}, "X25519 密钥必须是 32 字节的无填充 Base64URL");
export const tlsSettings = z.strictObject({
  enabled: z.boolean().default(false),
  server_name: clean(253).default(""),
  insecure: z.boolean().default(false),
  ech: echSettings.prefault({}),
  alpn: z
    .array(z.enum(["h2", "http/1.1", "h3"]))
    .max(3)
    .default([]),
  fingerprint: z
    .enum(["", "chrome", "firefox", "safari", "ios", "qq", "edge", "random"])
    .default(""),
  reality_public_key: x25519Key.default(""),
  reality_short_id: z
    .string()
    .regex(/^(?:[0-9a-fA-F]{2}){0,8}$/)
    .default(""),
});
// Rust consumes UTF-8 JSON. Reject lone UTF-16 surrogates before saving a node.
const transportText = (max: number) =>
  clean(max).refine(
    (value) => !/\p{Cs}/u.test(value),
    "传输字段不能包含未配对的 Unicode 代理字符",
  );
export const transportSettings = z
  .strictObject({
    kind: z
      .enum(["tcp", "ws", "grpc", "httpupgrade", "xhttp", "h2"])
      .default("tcp"),
    path: transportText(1024)
      .refine(
        (value) => new TextEncoder().encode(value).length <= 2048,
        "传输路径 UTF-8 不得超过 2048 字节",
      )
      .default("/"),
    host: transportText(253).default(""),
    hosts: z.array(transportText(253).min(1)).max(16).default([]),
    service_name: transportText(128).default(""),
    max_early_data: safeInt.max(4096).default(0),
    early_data_header_name: z.enum(["", "Sec-WebSocket-Protocol"]).default(""),
    mode: z
      .enum(["auto", "packet-up", "stream-up", "stream-one"])
      .default("auto"),
    extra: xhttpExtraSettings.prefault({}),
  })
  .superRefine((value, ctx) => {
    const issue = (field: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [field], message });
    if (["ws", "httpupgrade", "xhttp", "h2"].includes(value.kind)) {
      if (!value.path.startsWith("/") || /[\s#]/u.test(value.path))
        issue("path", "HTTP 传输路径必须以 / 开头，不能包含空白或片段");
      if (
        /[\s,\\/=?#@;]/u.test(value.host) ||
        new TextEncoder().encode(value.host).length > 253
      )
        issue("host", "Host 仅接受主机名或 IP 与可选端口");
    }
    // Clients and node cores disagree whether a query belongs to URL.Path here.
    if (["httpupgrade", "h2"].includes(value.kind) && /[?%]/u.test(value.path))
      issue(
        "path",
        "HTTPUpgrade/H2 路径不支持查询参数或百分号编码，请使用普通路径",
      );
    if (value.kind === "h2") {
      if (value.host) issue("host", "H2 请使用 Host 列表");
      if (
        new Set(
          value.hosts.map((host) =>
            host.replace(/[A-Z]/g, (letter) => letter.toLowerCase()),
          ),
        ).size !== value.hosts.length
      )
        issue("hosts", "H2 Host 不能重复");
      if (
        value.hosts.some(
          (host) =>
            /[\s,\\/=?#@;]/u.test(host) ||
            new TextEncoder().encode(host).length > 253,
        )
      )
        issue("hosts", "H2 Host 仅接受主机名或 IP 与可选端口");
    } else if (value.hosts.length) issue("hosts", "Host 列表只能用于 H2 传输");
    // Xray/Mihomo interpret ed in the path as early data. Keep one explicit source.
    if (
      value.kind === "ws" &&
      new URLSearchParams(
        value.path.includes("?")
          ? value.path.slice(value.path.indexOf("?") + 1)
          : "",
      ).has("ed")
    )
      issue("path", "请使用 Early Data 字段，不要在路径中设置 ed");
    if (value.max_early_data > 0) {
      if (
        value.kind !== "ws" ||
        value.early_data_header_name !== "Sec-WebSocket-Protocol"
      )
        issue(
          "max_early_data",
          "Early Data 仅支持 WebSocket 与 Sec-WebSocket-Protocol 请求头",
        );
    } else if (value.early_data_header_name)
      issue("early_data_header_name", "未启用 Early Data 时请清空请求头");
    if (value.kind !== "xhttp" && value.mode !== "auto")
      issue("mode", "XHTTP 模式只能用于 XHTTP 传输");
    if (value.kind !== "xhttp" && Object.keys(value.extra).length)
      issue("extra", "高级 XHTTP 参数只能用于 XHTTP 传输");
    if (value.mode === "stream-one" && value.extra.downloadSettings)
      issue("extra", "stream-one 使用同一请求上下行，不能配置独立下载连接");
    if (value.kind !== "grpc" && value.service_name)
      issue("service_name", "gRPC 服务名称只能用于 gRPC 传输");
  });
export const ss2022Cipher = z.enum([
  "2022-blake3-aes-128-gcm",
  "2022-blake3-aes-256-gcm",
]);
export const ss2022Settings = z.strictObject({
  server_key: z.string().max(44).default(""),
});
export const hysteria2Settings = z
  .strictObject({
    obfs: z
      .strictObject({
        enabled: z.boolean().default(false),
        password: clean(256)
          .refine(
            (value) => new TextEncoder().encode(value).length <= 256,
            "混淆密码 UTF-8 不得超过 256 字节",
          )
          .default(""),
      })
      .prefault({}),
    up_mbps: safeInt.max(100000).default(0),
    down_mbps: safeInt.max(100000).default(0),
    ports: hysteriaPorts.default(""),
    hop_interval: safeInt.min(5).max(86400).default(30),
  })
  .superRefine((value, ctx) => {
    if (!value.ports && value.hop_interval !== 30)
      ctx.addIssue({
        code: "custom",
        path: ["hop_interval"],
        message: "未启用端口跳跃时，间隔须保持默认 30 秒",
      });
  });
const durationSeconds = z
  .string()
  .regex(/^[1-9][0-9]{0,4}s$/, "请输入 1–86400 秒，如 30s")
  .refine(
    (value) => Number(value.slice(0, -1)) <= 86400,
    "时长不能超过 86400 秒",
  );
export const tuicSettings = z.strictObject({
  congestion_control: z.enum(["bbr", "cubic", "new_reno"]).default("bbr"),
  udp_relay_mode: z.enum(["native", "quic"]).default("native"),
  heartbeat: durationSeconds.default("10s"),
  zero_rtt_handshake: z.boolean().default(false),
});
export const anytlsClientSettings = z.strictObject({
  idle_session_check_interval: durationSeconds.default("30s"),
  idle_session_timeout: durationSeconds.default("30s"),
  min_idle_session: safeInt.max(1024).default(0),
});
export const anytlsSettings = z.strictObject({
  ...anytlsClientSettings.shape,
  padding_scheme: z
    .array(clean(256))
    .max(33)
    .default([])
    .superRefine((lines, ctx) => {
      if (!lines.length) return;
      const stop = /^stop=([1-9][0-9]?)$/.exec(lines[0] ?? "");
      const count = stop ? Number(stop[1]) : 0;
      const seen = new Set<number>();
      let valid = count >= 1 && count <= 32;
      for (const line of lines.slice(1)) {
        const match = /^(0|[1-9][0-9]?)=(.+)$/.exec(line);
        if (!match) {
          valid = false;
          continue;
        }
        const index = Number(match[1]);
        if (index >= count || seen.has(index)) valid = false;
        seen.add(index);
        const parts = match[2]!.split(",");
        if (index === 0 && parts.length !== 1) valid = false;
        for (const part of parts) {
          if (part === "c" && index !== 0) continue;
          const range = /^(0|[1-9][0-9]{0,4})-(0|[1-9][0-9]{0,4})$/.exec(part);
          if (
            !range ||
            Number(range[1]) > Number(range[2]) ||
            Number(range[2]) > 65535
          )
            valid = false;
        }
      }
      if (!valid)
        ctx.addIssue({
          code: "custom",
          message:
            "AnyTLS 填充需 stop=1..32、唯一包序号与 0..65535 有序范围；第 0 包仅一个范围",
        });
    }),
});
export const protocolSettings = z.strictObject({
  tls: tlsSettings.prefault({}),
  transport: transportSettings.prefault({}),
  cipher: z
    .enum([
      "aes-128-gcm",
      "aes-192-gcm",
      "aes-256-gcm",
      "chacha20-ietf-poly1305",
      ...ss2022Cipher.options,
    ])
    .default("aes-128-gcm"),
  flow: z.enum(["", "xtls-rprx-vision"]).default(""),
  reality_private_key: x25519Key.default(""),
  reality_server_port: z.number().int().min(1).max(65535).default(443),
  ech_private_key: echPrivateKey,
  ech_key_path: echKeyPath,
  encryption: encryptionSettings.prefault({}),
  ss2022: ss2022Settings.prefault({}),
  sip003: sip003Settings.prefault({}),
  multiplex: multiplexSettings.prefault({}),
  node: nodeConfigSettings.prefault({}),
  hysteria2: hysteria2Settings.prefault({}),
  tuic: tuicSettings.prefault({}),
  anytls: anytlsSettings.prefault({}),
});
export const serverInput = z
  .strictObject({
    ...nodeOperationFields,
    id: id.optional(),
    code: serverCode.nullable().optional(),
    machine_id: id.nullable().optional(),
    name: clean(100).min(1),
    type: protocol,
    host: clean(253)
      .min(1)
      .refine(
        (value) => new TextEncoder().encode(value).length <= 253,
        "节点地址 UTF-8 不得超过 253 字节",
      )
      .refine((s) => !/[\s,\/=?#@;]/.test(s), "Invalid hostname"),
    port: z.number().int().min(1).max(65535),
    server_port: z.number().int().min(1).max(65535),
    group_ids: z
      .array(id)
      .min(1)
      .max(20)
      .refine((a) => new Set(a).size === a.length),
    tags: z.array(clean(32)).max(20).default([]),
    protocol_settings: protocolSettings.prefault({}),
    rate_bps: z.number().int().min(0).max(1000000).default(10000),
    transfer_enable: safeInt.min(0).nullable().optional(),
    show: z.boolean().default(true),
    enabled: z.boolean().default(true),
    sort: z.number().int().min(0).default(0),
  })
  .superRefine((v, ctx) => {
    if ((v.id === undefined) !== (v.revision === undefined))
      ctx.addIssue({
        code: "custom",
        path: ["revision"],
        message: "编辑节点时须同时提交节点 ID 和版本号",
      });
    const p = v.protocol_settings;
    if (
      p.tls.fingerprint &&
      (!p.tls.enabled ||
        !["vmess", "vless", "trojan", "anytls"].includes(v.type))
    )
      ctx.addIssue({
        code: "custom",
        path: ["protocol_settings", "tls", "fingerprint"],
        message: "TLS 指纹仅支持启用 TLS 的 VMess/VLESS/Trojan/AnyTLS",
      });
    if (
      p.tls.fingerprint === "qq" &&
      (p.tls.ech.enabled || p.tls.reality_public_key)
    )
      ctx.addIssue({
        code: "custom",
        path: ["protocol_settings", "tls", "fingerprint"],
        message: "QQ 指纹不支持与 ECH 或 Reality 组合",
      });
    const nodeError = nodeConfigCombinationError(p.node, {
      type: v.type,
      tlsEnabled: p.tls.enabled || p.sip003.tls,
      reality: !!p.tls.reality_public_key,
      multiplex: p.multiplex.enabled,
      transport: p.transport.kind,
      encryption: p.encryption.enabled,
    });
    if (nodeError)
      ctx.addIssue({
        code: "custom",
        path: ["protocol_settings", "node"],
        message: nodeError,
      });
    const muxError = multiplexCombinationError(
      p.multiplex,
      v.type,
      p.transport.kind,
      p.flow,
      p.encryption.enabled,
    );
    if (muxError)
      ctx.addIssue({
        code: "custom",
        path: ["protocol_settings", "multiplex"],
        message: muxError,
      });
    if (["socks", "http"].includes(v.type)) {
      // These protocols have native transports; generic Xray parameters must
      // never be accepted and then silently discarded during rendering.
      const t = p.transport;
      if (
        t.kind !== "tcp" ||
        t.path !== "/" ||
        t.host ||
        t.hosts.length ||
        t.service_name ||
        t.max_early_data ||
        t.early_data_header_name ||
        t.mode !== "auto" ||
        Object.keys(t.extra).length
      )
        ctx.addIssue({
          code: "custom",
          path: ["protocol_settings", "transport"],
          message: "SOCKS5/HTTP 使用原生传输，通用传输参数须保持默认值",
        });
      if (
        p.tls.alpn.length ||
        p.tls.fingerprint ||
        (v.type === "socks" && p.tls.ech.enabled) ||
        p.tls.reality_public_key ||
        p.tls.reality_short_id ||
        (!p.tls.enabled && (p.tls.server_name || p.tls.insecure))
      )
        ctx.addIssue({
          code: "custom",
          path: ["protocol_settings", "tls"],
          message: "SOCKS5/HTTP 的 TLS 选项无效",
        });
      if (p.tls.server_name && !tlsDnsName.safeParse(p.tls.server_name).success)
        ctx.addIssue({
          code: "custom",
          path: ["protocol_settings", "tls", "server_name"],
          message: "SNI 须为有效 ASCII 域名，留空时使用节点连接地址",
        });
    }
    if (p.sip003.enabled && v.type !== "shadowsocks")
      ctx.addIssue({
        code: "custom",
        path: ["protocol_settings", "sip003"],
        message: "SIP003 只能用于 Shadowsocks 节点",
      });
    if (p.sip003.enabled && p.cipher === "aes-192-gcm")
      ctx.addIssue({
        code: "custom",
        path: ["protocol_settings", "sip003"],
        message: "AES-192-GCM 使用 Sing-box 节点入站，不能叠加 SIP003 插件",
      });
    if (
      p.node.kernel_type === "xray" &&
      v.type === "hysteria2" &&
      (p.hysteria2.obfs.enabled ||
        p.tls.ech.enabled ||
        p.tls.alpn.some((value) => value !== "h3"))
    )
      ctx.addIssue({
        code: "custom",
        path: ["protocol_settings", "node", "kernel_type"],
        message:
          "当前 Xboard-node 的 Xray Hysteria2 入站仅支持 h3，无法配置 Salamander 或 ECH",
      });
    if (p.tls.ech.enabled) {
      if (
        ![
          "vmess",
          "vless",
          "trojan",
          "anytls",
          "hysteria2",
          "tuic",
          "http",
        ].includes(v.type) ||
        !p.tls.enabled ||
        p.tls.insecure ||
        p.tls.reality_public_key ||
        !tlsDnsName.safeParse(p.tls.server_name).success
      )
        ctx.addIssue({
          code: "custom",
          path: ["protocol_settings", "tls", "ech"],
          message:
            "ECH 须用于支持的协议，启用证书验证、填写 SNI 域名且不能叠加 Reality",
        });
      if (p.ech_private_key && p.ech_key_path)
        ctx.addIssue({
          code: "custom",
          path: ["protocol_settings", "ech_key_path"],
          message: "ECH 密钥内容与文件路径只能填写一种",
        });
      if (p.tls.ech.config && !p.ech_private_key && !p.ech_key_path)
        ctx.addIssue({
          code: "custom",
          path: ["protocol_settings", "ech_private_key"],
          message: "静态 ECH 配置需要配对的服务端密钥或节点密钥文件路径",
        });
    } else if (p.ech_private_key || p.ech_key_path)
      ctx.addIssue({
        code: "custom",
        path: ["protocol_settings", "ech_private_key"],
        message: "关闭 ECH 时请清空服务端密钥",
      });
    if (p.encryption.enabled && v.type !== "vless")
      ctx.addIssue({
        code: "custom",
        path: ["protocol_settings", "encryption"],
        message: "VLESS 加密只能用于 VLESS 节点",
      });
    if (
      p.transport.kind === "xhttp" &&
      !["vless", "vmess", "trojan"].includes(v.type)
    )
      ctx.addIssue({
        code: "custom",
        path: ["protocol_settings", "transport", "kind"],
        message: "XHTTP 仅支持 VMess、VLESS 和 Trojan",
      });
    if (
      v.type !== "anytls" &&
      (p.anytls.padding_scheme.length ||
        p.anytls.idle_session_check_interval !== "30s" ||
        p.anytls.idle_session_timeout !== "30s" ||
        p.anytls.min_idle_session !== 0)
    )
      ctx.addIssue({
        code: "custom",
        message: "AnyTLS 参数只能用于 AnyTLS 节点",
        path: ["protocol_settings", "anytls"],
      });
    if (
      v.type === "naive" &&
      (p.tls.insecure || p.tls.fingerprint || p.tls.alpn.length)
    )
      ctx.addIssue({
        code: "custom",
        message:
          "Naive 使用 Chromium TLS，不支持跳过验证、自定义 ALPN 或 uTLS 指纹",
        path: ["protocol_settings", "tls"],
      });
    const keySize =
      p.cipher === "2022-blake3-aes-128-gcm"
        ? 16
        : p.cipher === "2022-blake3-aes-256-gcm"
          ? 32
          : 0;
    if (keySize) {
      let valid = false;
      try {
        const raw = atob(p.ss2022.server_key);
        valid = raw.length === keySize && btoa(raw) === p.ss2022.server_key;
      } catch {
        /* Strict canonical Base64, not URL-safe or passphrases. */
      }
      if (v.type !== "shadowsocks" || !valid)
        ctx.addIssue({
          code: "custom",
          message: `SS2022 需要 Shadowsocks 协议和 ${keySize} 字节标准 Base64 服务器密钥`,
          path: ["protocol_settings", "ss2022", "server_key"],
        });
    } else if (p.ss2022.server_key)
      ctx.addIssue({
        code: "custom",
        message: "当前加密方式不使用 SS2022 服务器密钥",
        path: ["protocol_settings", "ss2022"],
      });
    const hy = p.hysteria2;
    if (
      v.type !== "hysteria2" &&
      (hy.obfs.enabled ||
        hy.obfs.password ||
        hy.up_mbps ||
        hy.down_mbps ||
        hy.ports ||
        hy.hop_interval !== 30)
    )
      ctx.addIssue({
        code: "custom",
        message: "Hysteria2 参数只能用于 Hysteria2 节点",
        path: ["protocol_settings", "hysteria2"],
      });
    if (hy.obfs.enabled && !hy.obfs.password.trim())
      ctx.addIssue({
        code: "custom",
        message: "启用 Salamander 时必须填写混淆密码",
        path: ["protocol_settings", "hysteria2", "obfs"],
      });
    if (!hy.obfs.enabled && hy.obfs.password)
      ctx.addIssue({
        code: "custom",
        message: "关闭混淆时请清空混淆密码",
        path: ["protocol_settings", "hysteria2", "obfs"],
      });
    if (
      v.type !== "tuic" &&
      (p.tuic.congestion_control !== "bbr" ||
        p.tuic.udp_relay_mode !== "native" ||
        p.tuic.heartbeat !== "10s" ||
        p.tuic.zero_rtt_handshake)
    )
      ctx.addIssue({
        code: "custom",
        message: "TUIC 参数只能用于 TUIC 节点",
        path: ["protocol_settings", "tuic"],
      });
    if (
      Boolean(p.reality_private_key) !== Boolean(p.tls.reality_public_key) ||
      (!p.tls.reality_public_key && p.tls.reality_short_id)
    )
      ctx.addIssue({
        code: "custom",
        message: "Reality 必须同时提供公钥和私钥",
        path: ["protocol_settings"],
      });
    if (v.type === "shadowsocks" && v.protocol_settings.tls.enabled)
      ctx.addIssue({
        code: "custom",
        message: "原生 Shadowsocks 不支持 TLS；WSS 请使用 SIP003 的 TLS 选项",
        path: ["protocol_settings", "tls"],
      });
    if (
      v.protocol_settings.flow &&
      (v.type !== "vless" ||
        !v.protocol_settings.tls.enabled ||
        v.protocol_settings.transport.kind !== "tcp")
    )
      ctx.addIssue({
        code: "custom",
        message: "Vision flow 需要 VLESS/TCP/TLS",
        path: ["protocol_settings", "flow"],
      });
    if (
      ["trojan", "hysteria2", "tuic", "anytls", "naive"].includes(v.type) &&
      !v.protocol_settings.tls.enabled
    )
      ctx.addIssue({
        code: "custom",
        message: "此协议必须启用 TLS",
        path: ["protocol_settings", "tls"],
      });
    const reality = v.protocol_settings.tls.reality_public_key;
    if (!reality && p.reality_server_port !== 443)
      ctx.addIssue({
        code: "custom",
        path: ["protocol_settings", "reality_server_port"],
        message: "未启用 Reality 时握手目标端口须为默认 443",
      });
    if (
      reality &&
      (!["vless", "trojan"].includes(v.type) ||
        !v.protocol_settings.tls.enabled ||
        !["tcp", "xhttp"].includes(v.protocol_settings.transport.kind) ||
        p.tls.insecure ||
        !tlsDnsName.safeParse(p.tls.server_name).success ||
        !v.protocol_settings.reality_private_key)
    )
      ctx.addIssue({
        code: "custom",
        message:
          "Reality 需要 VLESS 或 Trojan、TCP 或 XHTTP、验证开启的 TLS、SNI 域名及配对密钥",
        path: ["protocol_settings"],
      });
    if (p.transport.kind === "xhttp") {
      if (reality && p.transport.extra.downloadSettings)
        ctx.addIssue({
          code: "custom",
          path: ["protocol_settings", "transport", "extra"],
          message: "Reality XHTTP 暂不支持独立下载连接",
        });
      if (
        (reality || v.type !== "vless") &&
        (p.tls.insecure || p.tls.alpn.some((value) => value !== "h2"))
      )
        ctx.addIssue({
          code: "custom",
          path: ["protocol_settings", "tls"],
          message:
            "VMess/Trojan 或 Reality XHTTP 必须验证 TLS；ALPN 仅支持 h2 或留空",
        });
      if (v.type !== "vless" && p.tls.ech.enabled)
        ctx.addIssue({
          code: "custom",
          path: ["protocol_settings", "tls", "ech"],
          message: "VMess/Trojan XHTTP 的通用 URI 无法表达 ECH",
        });
    }
    if (
      p.transport.kind === "h2" &&
      (!["vmess", "vless", "trojan"].includes(v.type) ||
        p.node.kernel_type !== "singbox" ||
        !p.tls.enabled ||
        p.tls.alpn.length > 1 ||
        p.tls.alpn.some((alpn) => alpn !== "h2") ||
        reality ||
        p.flow ||
        p.encryption.enabled)
    )
      ctx.addIssue({
        code: "custom",
        path: ["protocol_settings", "transport"],
        message:
          "H2 需要 Sing-box 内核、VMess/VLESS/Trojan、TLS，ALPN 仅 h2 或留空，不能叠加 Reality、Vision 或 VLESS 新加密",
      });
    if (
      v.type === "shadowsocks" &&
      p.cipher === "aes-192-gcm" &&
      p.node.kernel_type !== "singbox"
    )
      ctx.addIssue({
        code: "custom",
        path: ["protocol_settings", "cipher"],
        message: "AES-192-GCM 需要 Sing-box 节点内核",
      });
    if (
      ["hysteria2", "tuic", "shadowsocks", "anytls", "naive"].includes(
        v.type,
      ) &&
      v.protocol_settings.transport.kind !== "tcp"
    )
      ctx.addIssue({
        code: "custom",
        message: "此协议不支持该传输配置",
        path: ["protocol_settings", "transport"],
      });
  });
export const planInput = z.strictObject({
  id: id.optional(),
  name: clean(100).min(1),
  content: z.string().max(4000).default(""),
  tags: z.array(clean(32).min(1)).max(20).optional(),
  group_id: id,
  transfer_enable: safeInt.min(1),
  speed_limit: safeInt.max(100000).default(0),
  device_limit: safeInt.max(10000).default(0),
  reset_traffic_method: planResetPolicy.default("monthly"),
  renew: z.boolean().default(true),
  capacity_limit: z
    .number()
    .int()
    .min(0)
    .max(2147483647)
    .nullable()
    .default(null),
  sort: safeInt.default(0),
});
export const onlinePayload = z
  .record(
    z.string().regex(/^[1-9][0-9]{0,9}$/),
    z.array(z.union([z.ipv4(), z.ipv6()])).max(100),
  )
  .refine(
    (v) => Object.values(v).reduce((n, a) => n + a.length, 0) <= 1000,
    "Maximum 1000 online IPs",
  );

export interface User {
  id: number;
  email: string;
  plan_id: number | null;
  transfer_enable: number;
  u: number;
  d: number;
  expired_at: number | null;
  device_limit: number;
  is_admin: number;
}
export interface Plan {
  tags: string[];
  id: number;
  name: string;
  content: string;
  transfer_enable: number;
  speed_limit: number;
  device_limit: number;
  capacity_limit: number | null;
  active_count: number;
  remaining_capacity: number | null;
  is_full: boolean;
}
export interface PublishedKnowledgeArticle {
  id: number;
  category: string;
  title: string;
  body: string;
  updated_at: number;
}
export type KnowledgeCatalog = Record<string, PublishedKnowledgeArticle[]> | [];

export interface Notice {
  id: number;
  title: string;
  content: string;
  created_at: number;
  updated_at: number;
  revision: number;
  img_url: string;
  tags: string[];
  popup: boolean;
}
/** Live user-facing node state; deliberately separate from the cached subscription. */
export interface UserNodeStatus {
  id: number;
  name: string;
  tags: string[];
  online: boolean;
  rate_bps: number;
}
export interface SubscriptionNode {
  id: number;
  subscription_id?: string;
  name: string;
  protocol: z.infer<typeof protocol>;
  host: string;
  port: number;
  tags: string[];
  encryption?: string;
  tls: z.infer<typeof tlsSettings>;
  transport: z.infer<typeof transportSettings>;
  cipher: string;
  flow: string;
  ss2022?: z.infer<typeof ss2022Settings>;
  sip003?: z.infer<typeof sip003Settings>;
  multiplex?: z.infer<typeof multiplexSettings>;
  hysteria2?: z.infer<typeof hysteria2Settings>;
  tuic?: z.infer<typeof tuicSettings>;
  anytls?: z.infer<typeof anytlsClientSettings>;
}
export interface SubscriptionInput {
  format: z.infer<typeof format>;
  credential: string;
  user_id?: number;
  nodes: SubscriptionNode[];
  include?: string[];
  exclude?: string[];
  types?: z.infer<typeof protocol>[];
  template?: JsonObject;
}
export interface SubscriptionOutput {
  content: string;
  content_type: string;
  count: number;
  warnings: string[];
}
export interface ApiEnvelope<T> {
  data: T;
}

export type JsonValue =
  string | number | boolean | null | JsonValue[] | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}
export const templateRevision = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER - 1);
export const subscriptionTemplateInput = z
  .object({
    id: id.optional(),
    revision: templateRevision.optional(),
    name: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .refine((v) => !/[\x00-\x1f\x7f]/.test(v), "Invalid template name"),
    format: templateFormat,
    content: z.record(z.string(), z.unknown()),
  })
  .strict()
  .refine((v) => v.id === undefined || v.revision !== undefined, {
    message: "Updating a template requires revision",
    path: ["revision"],
  });
export interface SubscriptionTemplate {
  id: number;
  name: string;
  format: TemplateFormat;
  content: JsonObject;
  enabled: number;
  revision: number;
  created_at: number;
  updated_at: number;
}
export type ActiveSubscriptionTemplate = Pick<
  SubscriptionTemplate,
  "id" | "name" | "format" | "content" | "revision"
>;
export interface ActiveSubscriptionTemplates {
  revision: number;
  templates: ActiveSubscriptionTemplate[];
}

export * from "./user-operations";
export * from "./user-filters";
