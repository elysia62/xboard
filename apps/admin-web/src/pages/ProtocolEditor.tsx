import { useState } from "react";
import {
  api,
  ADMIN,
  type AdminNode,
  type ProtocolSettings,
  type RealityKeys,
  type Shadowsocks2022Key,
} from "@xboard/api-client";
import {
  protocolSettings,
  multiplexSettings,
  nodeConfigSettings,
  type VlessKeyType,
} from "@xboard/contracts";
import { Alert, Button, CopyButton, Field, Input, messageOf } from "@xboard/ui";
import { EchFields, VlessEncryptionFields } from "./AdvancedTlsFields";
import { XhttpAdvancedFields } from "./XhttpAdvancedFields";
import { Sip003Fields } from "./Sip003Fields";
import { MultiplexFields } from "./MultiplexFields";
import {
  AnyTlsClientFields,
  AnyTlsPaddingField,
  TuicClientFields,
} from "./ClientProtocolFields";

type Protocol = AdminNode["type"];
const echProtocols: readonly Protocol[] = [
  "vmess",
  "vless",
  "trojan",
  "anytls",
  "hysteria2",
  "tuic",
  "http",
];
export const defaultProtocolSettings: ProtocolSettings = {
  tls: {
    enabled: false,
    server_name: "",
    insecure: false,
    alpn: [],
    fingerprint: "",
    reality_public_key: "",
    reality_short_id: "",
    ech: { enabled: false, config: "", query_server_name: "" },
  },
  transport: {
    kind: "tcp",
    path: "/",
    host: "",
    hosts: [],
    service_name: "",
    max_early_data: 0,
    early_data_header_name: "",
    mode: "auto",
    extra: {},
  },
  cipher: "aes-128-gcm",
  flow: "",
  reality_private_key: "",
  reality_server_port: 443,
  ech_private_key: "",
  ech_key_path: "",
  encryption: { enabled: false, encryption: "", decryption: "" },
  ss2022: { server_key: "" },
  multiplex: multiplexSettings.parse({}),
  node: nodeConfigSettings.parse({}),
  sip003: { enabled: false, host: "", path: "/", tls: false, mux: true },
  hysteria2: {
    obfs: { enabled: false, password: "" },
    up_mbps: 0,
    down_mbps: 0,
    ports: "",
    hop_interval: 30,
  },
  tuic: {
    congestion_control: "bbr",
    udp_relay_mode: "native",
    heartbeat: "10s",
    zero_rtt_handshake: false,
  },
  anytls: {
    padding_scheme: [],
    idle_session_check_interval: "30s",
    idle_session_timeout: "30s",
    min_idle_session: 0,
  },
};
export function settingsForProtocol(
  settings: ProtocolSettings,
  type: Protocol,
  previousType?: Protocol | "",
): ProtocolSettings {
  const value = structuredClone(settings);
  if (type !== "shadowsocks") {
    value.cipher = "aes-128-gcm";
    value.ss2022 = { server_key: "" };
    value.sip003 = structuredClone(defaultProtocolSettings.sip003);
  }
  if (type !== "hysteria2")
    value.hysteria2 = structuredClone(defaultProtocolSettings.hysteria2);
  if (!["vmess", "vless", "trojan"].includes(type))
    value.multiplex = multiplexSettings.parse({});
  if (type !== "anytls")
    value.anytls = structuredClone(defaultProtocolSettings.anytls);
  if (type !== "tuic")
    value.tuic = structuredClone(defaultProtocolSettings.tuic);
  if (type !== "vless") {
    value.encryption = structuredClone(defaultProtocolSettings.encryption);
    value.flow = "";
  }
  if (!["vless", "trojan"].includes(type)) {
    value.reality_private_key = "";
    value.reality_server_port = 443;
    value.tls.reality_public_key = "";
    value.tls.reality_short_id = "";
  }
  if (["shadowsocks", "hysteria2", "tuic", "anytls", "naive"].includes(type)) {
    value.transport = structuredClone(defaultProtocolSettings.transport);
    if (type !== "anytls") value.tls.fingerprint = "";
    value.tls.enabled = type !== "shadowsocks";
  }
  if (
    type === "tuic" &&
    previousType !== undefined &&
    previousType !== "tuic"
  ) {
    value.tls.alpn = ["h3"];
  } else if (previousType === "tuic" && type !== "tuic") {
    value.tls.alpn = [];
  }
  if (
    previousType !== undefined &&
    previousType !== type &&
    value.node.kernel_type === "xray" &&
    !value.node.custom_outbounds.length &&
    !value.node.custom_routes.length &&
    ["anytls", "tuic", "naive", "http", "socks"].includes(type)
  ) {
    value.node.kernel_type = "singbox";
  }
  if (
    previousType !== undefined &&
    previousType !== "hysteria2" &&
    type === "hysteria2" &&
    value.node.kernel_type === "xray"
  ) {
    value.tls.alpn = ["h3"];
    value.tls.ech = structuredClone(defaultProtocolSettings.tls.ech);
    value.ech_private_key = "";
    value.ech_key_path = "";
  }
  if (type === "shadowsocks") {
    value.tls.server_name = "";
    value.tls.insecure = false;
    value.tls.alpn = [];
  }
  if (type === "naive") {
    value.tls.insecure = false;
    value.tls.alpn = [];
  }
  if (["socks", "http"].includes(type)) {
    value.transport = structuredClone(defaultProtocolSettings.transport);
    value.tls.fingerprint = "";
    value.tls.alpn = [];
    if (type === "socks" && value.node.kernel_type === "singbox")
      value.tls.enabled = false;
    if (!value.tls.enabled) {
      value.tls.server_name = "";
      value.tls.insecure = false;
    }
  }
  if (type === "trojan") value.tls.enabled = true;
  if (
    !echProtocols.includes(type) ||
    !value.tls.enabled ||
    value.tls.reality_public_key ||
    value.reality_private_key
  ) {
    value.tls.ech = structuredClone(defaultProtocolSettings.tls.ech);
    value.ech_private_key = "";
    value.ech_key_path = "";
  }
  if (value.transport.kind === "xhttp" && type !== "vless") {
    value.tls.insecure = false;
    value.tls.alpn = value.tls.alpn.filter((alpn) => alpn === "h2");
    value.tls.ech = structuredClone(defaultProtocolSettings.tls.ech);
    value.ech_private_key = "";
    value.ech_key_path = "";
  }
  return value;
}

function changeTransport(
  current: ProtocolSettings,
  kind: ProtocolSettings["transport"]["kind"],
  strictTls: boolean,
): ProtocolSettings {
  const next = structuredClone(current);
  next.transport = { ...defaultProtocolSettings.transport, kind };
  if (kind !== "tcp") {
    next.flow = "";
    next.multiplex.brutal = structuredClone(
      defaultProtocolSettings.multiplex.brutal,
    );
  }
  if (kind === "h2") {
    next.node.kernel_type = "singbox";
    next.tls.enabled = true;
    next.tls.alpn = ["h2"];
    next.encryption = structuredClone(defaultProtocolSettings.encryption);
  }
  if (kind === "xhttp") {
    next.node.kernel_type = "xray";
    next.multiplex = structuredClone(defaultProtocolSettings.multiplex);
    if (strictTls) {
      next.tls.insecure = false;
      next.tls.alpn = next.tls.alpn.filter((alpn) => alpn === "h2");
      next.tls.ech = structuredClone(defaultProtocolSettings.tls.ech);
      next.ech_private_key = "";
      next.ech_key_path = "";
    }
  }
  return next;
}

export function ProtocolEditor({
  type,
  value,
  onChange,
  disabled,
  onLock,
}: {
  type: Protocol;
  value: ProtocolSettings;
  onChange: (value: ProtocolSettings) => void;
  disabled: boolean;
  onLock: (generating: boolean) => void;
}) {
  const [realityEnabled, setRealityEnabled] = useState(
    Boolean(value.tls.reality_public_key || value.reality_private_key),
  );
  const [advanced, setAdvanced] = useState(false),
    [xhttpEditing, setXhttpEditing] = useState(false),
    [json, setJson] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [generating, setGenerating] = useState<
    "ss2022" | "reality" | "ech" | "vless" | null
  >(null);
  const locked = disabled || !!generating;
  const ss2022 = type === "shadowsocks" && value.cipher.startsWith("2022-");
  const transportSupported =
    type === "vless" || type === "vmess" || type === "trojan";
  const basicProxy = type === "socks" || type === "http";
  const xrayHysteria =
    type === "hysteria2" && value.node.kernel_type === "xray";
  const managedKernel = Boolean(
    value.node.custom_outbounds.length || value.node.custom_routes.length,
  );
  const strictXhttp =
    value.transport.kind === "xhttp" && (type !== "vless" || realityEnabled);
  const canUseMux =
    value.transport.kind !== "xhttp" &&
    !value.flow &&
    !value.encryption.enabled &&
    value.node.kernel_type !== "xray";
  const canUseEncryption =
    value.transport.kind !== "h2" &&
    !value.multiplex.enabled &&
    !(managedKernel && value.node.kernel_type === "singbox");
  const tls = (patch: Partial<ProtocolSettings["tls"]>) =>
    onChange({ ...value, tls: { ...value.tls, ...patch } });
  const generate = async (
    kind: "ss2022" | "reality" | "ech" | "vless",
    options: { publicName?: string; keyTypes?: VlessKeyType[] } = {},
  ) => {
    setGenerating(kind);
    onLock(true);
    setError("");
    setNotice("");
    try {
      if (kind === "ss2022") {
        const result = await api.post<Shadowsocks2022Key>(
          ADMIN + "/server/manage/generateKey",
          { kind, cipher: value.cipher },
        );
        onChange({ ...value, ss2022: { server_key: result.server_key } });
      } else if (kind === "vless") {
        const result = await api.post<{
          encryption: string;
          decryption: string;
        }>(ADMIN + "/server/manage/generateKey", {
          kind,
          key_types: options.keyTypes,
        });
        onChange({ ...value, encryption: { enabled: true, ...result } });
      } else if (kind === "ech") {
        const result = await api.post<{ key: string; config: string }>(
          ADMIN + "/server/manage/generateKey",
          { kind, public_name: options.publicName },
        );
        onChange({
          ...value,
          ech_private_key: result.key,
          ech_key_path: "",
          reality_private_key: "",
          reality_server_port: 443,
          tls: {
            ...value.tls,
            enabled: true,
            insecure: false,
            reality_public_key: "",
            reality_short_id: "",
            ech: { ...value.tls.ech, enabled: true, config: result.config },
          },
        });
        setRealityEnabled(false);
      } else {
        const result = await api.post<RealityKeys>(
          ADMIN + "/server/manage/generateKey",
          { kind },
        );
        onChange({
          ...value,
          reality_private_key: result.private_key,
          ech_private_key: "",
          ech_key_path: "",
          transport: ["tcp", "xhttp"].includes(value.transport.kind)
            ? value.transport
            : structuredClone(defaultProtocolSettings.transport),
          flow: value.transport.kind === "xhttp" ? "" : value.flow,
          tls: {
            ...value.tls,
            enabled: true,
            fingerprint: value.tls.fingerprint || "chrome",
            insecure: false,
            alpn: value.transport.kind === "xhttp" ? [] : value.tls.alpn,
            reality_public_key: result.public_key,
            reality_short_id: result.short_id,
            ech: structuredClone(defaultProtocolSettings.tls.ech),
          },
        });
        setRealityEnabled(true);
      }
      setNotice(
        "新密钥已填入草稿，保存节点后才会生效。保存后请更新节点端配置与客户端订阅。",
      );
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setGenerating(null);
      onLock(false);
    }
  };
  const applyJson = () => {
    setError("");
    setNotice("");
    try {
      const parsed = protocolSettings.parse(JSON.parse(json));
      const normalized = settingsForProtocol(parsed, type);
      onChange(normalized);
      setRealityEnabled(
        Boolean(
          normalized.tls.reality_public_key || normalized.reality_private_key,
        ),
      );
      setAdvanced(false);
      onLock(false);
      setNotice("JSON 已应用到表单，请检查字段后保存节点。");
    } catch (e) {
      setError(
        e instanceof SyntaxError
          ? "JSON 格式错误，请检查引号、逗号和括号。"
          : messageOf(e),
      );
    }
  };
  return (
    <section className="protocol-editor stack" aria-label="协议参数">
      <div className="row-between">
        <div>
          <h3>协议参数</h3>
        </div>
        <Button
          variant="ghost"
          disabled={locked || advanced || xhttpEditing}
          onClick={() => {
            setJson(JSON.stringify(value, null, 2));
            setAdvanced(true);
            onLock(true);
            setError("");
            setNotice("");
          }}
        >
          高级 JSON
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="info">{notice}</Alert>}
      <fieldset
        className="protocol-fields stack"
        disabled={locked || advanced || xhttpEditing}
      >
        {basicProxy && (
          <p className="tiny muted">
            {type === "socks"
              ? value.node.kernel_type === "singbox"
                ? "Xboard-node 的 Sing-box SOCKS5 入站使用明文。"
                : "SOCKS5 可转发 TCP 和 UDP。TLS 需要支持该入站的独立代理或外部终止点。"
              : "HTTP CONNECT 只代理 TCP。启用 TLS 后使用 HTTPS 代理。"}
          </p>
        )}
        {type === "anytls" && (
          <AnyTlsPaddingField
            value={value.anytls.padding_scheme}
            onChange={(padding_scheme) =>
              onChange({
                ...value,
                anytls: { ...value.anytls, padding_scheme },
              })
            }
          />
        )}
        {type === "anytls" && (
          <AnyTlsClientFields
            value={value.anytls}
            onChange={(anytls) => onChange({ ...value, anytls })}
          />
        )}
        {type === "naive" && (
          <p className="tiny muted">需要支持 Cronet 的 Sing-box 1.13+。</p>
        )}
        {type === "shadowsocks" && (
          <>
            <Field
              label="Shadowsocks 加密算法"
              hint="切换算法会清空服务端密钥。"
            >
              <select
                value={value.cipher}
                onChange={(event) => {
                  onChange({
                    ...value,
                    cipher: event.target.value as ProtocolSettings["cipher"],
                    ss2022: { server_key: "" },
                    ...(event.target.value === "aes-192-gcm"
                      ? {
                          node: { ...value.node, kernel_type: "singbox" },
                          sip003: structuredClone(
                            defaultProtocolSettings.sip003,
                          ),
                        }
                      : {}),
                  });
                  setNotice(
                    event.target.value === "aes-192-gcm"
                      ? "AES-192-GCM 使用 Sing-box 节点内核，已关闭不兼容的 SIP003 传输。"
                      : "",
                  );
                }}
              >
                {[
                  "aes-128-gcm",
                  "aes-192-gcm",
                  "aes-256-gcm",
                  "chacha20-ietf-poly1305",
                  "2022-blake3-aes-128-gcm",
                  "2022-blake3-aes-256-gcm",
                ].map((cipher) => (
                  <option key={cipher} value={cipher}>
                    {cipher}
                  </option>
                ))}
              </select>
            </Field>
            {ss2022 && (
              <>
                <Field
                  label="SS2022 服务端密钥"
                  hint={`标准 Base64 编码的 ${value.cipher.includes("128") ? 16 : 32} 字节密钥；切换密钥后需同步节点和订阅。`}
                >
                  <Input
                    type="password"
                    value={value.ss2022.server_key}
                    onChange={(event) =>
                      onChange({
                        ...value,
                        ss2022: { server_key: event.target.value },
                      })
                    }
                    autoComplete="off"
                    spellCheck={false}
                    required
                    maxLength={44}
                    placeholder="点击下方按钮生成，或粘贴已有密钥"
                  />
                </Field>
                <div className="row-wrap">
                  <Button
                    loading={generating === "ss2022"}
                    variant="secondary"
                    onClick={() => {
                      void generate("ss2022");
                    }}
                  >
                    生成 SS2022 服务端密钥
                  </Button>
                  {value.ss2022.server_key && (
                    <CopyButton
                      value={value.ss2022.server_key}
                      label="复制服务端密钥"
                    />
                  )}
                </div>
              </>
            )}
            <Sip003Fields
              value={value.sip003}
              disabled={locked || value.cipher === "aes-192-gcm"}
              onChange={(sip003) => onChange({ ...value, sip003 })}
            />
          </>
        )}
        {type !== "shadowsocks" && (
          <>
            <div className="form-grid">
              <Field label="安全性">
                <select
                  value={
                    realityEnabled
                      ? "reality"
                      : value.tls.enabled
                        ? "tls"
                        : "none"
                  }
                  disabled={
                    !["vless", "trojan"].includes(type) &&
                    ["hysteria2", "tuic", "anytls", "naive"].includes(type)
                  }
                  onChange={(event) => {
                    const reality = event.target.value === "reality";
                    const enabled = event.target.value !== "none";
                    setRealityEnabled(reality);
                    setNotice("");
                    onChange({
                      ...value,
                      reality_private_key: "",
                      reality_server_port: 443,
                      ech_private_key:
                        reality || !enabled ? "" : value.ech_private_key,
                      ech_key_path:
                        reality || !enabled ? "" : value.ech_key_path,
                      transport:
                        reality &&
                        !["tcp", "xhttp"].includes(value.transport.kind)
                          ? structuredClone(defaultProtocolSettings.transport)
                          : value.transport,
                      flow:
                        !enabled || value.transport.kind !== "tcp"
                          ? ""
                          : value.flow,
                      tls: {
                        ...value.tls,
                        enabled,
                        ...(basicProxy && !enabled ? { server_name: "" } : {}),
                        insecure:
                          reality || !enabled ? false : value.tls.insecure,
                        reality_public_key: "",
                        reality_short_id: "",
                        alpn:
                          reality && value.transport.kind === "xhttp"
                            ? []
                            : value.tls.alpn,
                        ech:
                          reality || !enabled
                            ? structuredClone(defaultProtocolSettings.tls.ech)
                            : value.tls.ech,
                        fingerprint: enabled
                          ? value.tls.fingerprint || (reality ? "chrome" : "")
                          : "",
                      },
                    });
                  }}
                >
                  <option
                    value="none"
                    disabled={
                      [
                        "trojan",
                        "hysteria2",
                        "tuic",
                        "anytls",
                        "naive",
                      ].includes(type) || value.transport.kind === "h2"
                    }
                  >
                    无
                  </option>
                  <option
                    value="tls"
                    disabled={
                      type === "socks" && value.node.kernel_type === "singbox"
                    }
                  >
                    TLS
                  </option>
                  {["vless", "trojan"].includes(type) && (
                    <option
                      value="reality"
                      disabled={
                        value.tls.fingerprint === "qq" ||
                        Boolean(value.transport.extra.downloadSettings)
                      }
                    >
                      Reality
                    </option>
                  )}
                </select>
              </Field>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={value.tls.insecure}
                  disabled={
                    !value.tls.enabled ||
                    realityEnabled ||
                    value.tls.ech.enabled ||
                    strictXhttp ||
                    type === "naive"
                  }
                  onChange={(event) => tls({ insecure: event.target.checked })}
                />
                允许不安全连接
              </label>
            </div>
            {value.tls.enabled && (
              <div className="form-grid">
                <Field label="服务器名称指示(SNI)">
                  <Input
                    value={value.tls.server_name}
                    onChange={(event) =>
                      tls({ server_name: event.target.value })
                    }
                    placeholder={
                      realityEnabled
                        ? "例如：example.com"
                        : ["vless", "vmess", "trojan"].includes(type)
                          ? "不使用请留空"
                          : "当节点地址与证书不一致时用于证书验证"
                    }
                    maxLength={253}
                    required={realityEnabled || value.tls.ech.enabled}
                  />
                </Field>
                {!["hysteria2", "tuic", "naive", "socks", "http"].includes(
                  type,
                ) && (
                  <Field
                    label="TLS 指纹"
                    hint={
                      value.tls.fingerprint === "qq"
                        ? "QQ 指纹适用于普通 TLS。启用 ECH 或 Reality 前请选择其他指纹。"
                        : undefined
                    }
                  >
                    <select
                      value={value.tls.fingerprint}
                      onChange={(event) =>
                        tls({
                          fingerprint: event.target
                            .value as ProtocolSettings["tls"]["fingerprint"],
                        })
                      }
                    >
                      {[
                        "",
                        "chrome",
                        "firefox",
                        "safari",
                        "ios",
                        "qq",
                        "edge",
                        "random",
                      ].map((fingerprint) => (
                        <option
                          key={fingerprint}
                          value={fingerprint}
                          disabled={
                            fingerprint === "qq" &&
                            (realityEnabled || value.tls.ech.enabled)
                          }
                        >
                          {fingerprint || "使用客户端默认"}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                {!basicProxy && (
                  <div className="span-2">
                    <div className="field">
                      <span>ALPN（可选）</span>
                      {type === "naive" && (
                        <small>
                          Naive 由 Chromium 管理 TLS 与 ALPN，证书验证保持开启。
                        </small>
                      )}
                      <div className="row-wrap">
                        {(["h2", "http/1.1", "h3"] as const).map((alpn) => (
                          <label className="check-row" key={alpn}>
                            <input
                              type="checkbox"
                              checked={value.tls.alpn.includes(alpn)}
                              disabled={
                                type === "naive" ||
                                (xrayHysteria &&
                                  alpn !== "h3" &&
                                  !value.tls.alpn.includes(alpn)) ||
                                ((value.transport.kind === "h2" ||
                                  strictXhttp) &&
                                  alpn !== "h2")
                              }
                              onChange={(event) =>
                                tls({
                                  alpn: event.target.checked
                                    ? [...value.tls.alpn, alpn]
                                    : value.tls.alpn.filter(
                                        (item) => item !== alpn,
                                      ),
                                })
                              }
                            />
                            {alpn}
                          </label>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
        {echProtocols.includes(type) && (
          <div className="stack">
            <label className="check-row">
              <input
                type="checkbox"
                checked={value.tls.ech.enabled}
                disabled={
                  (xrayHysteria && !value.tls.ech.enabled) ||
                  value.tls.fingerprint === "qq" ||
                  (value.transport.kind === "xhttp" && type !== "vless")
                }
                onChange={(event) => {
                  const enabled = event.target.checked;
                  if (enabled) setRealityEnabled(false);
                  setNotice("");
                  onChange({
                    ...value,
                    ech_private_key: "",
                    ech_key_path: "",
                    reality_private_key: enabled
                      ? ""
                      : value.reality_private_key,
                    reality_server_port: enabled
                      ? 443
                      : value.reality_server_port,
                    tls: {
                      ...value.tls,
                      enabled: enabled || value.tls.enabled,
                      insecure: enabled ? false : value.tls.insecure,
                      reality_public_key: enabled
                        ? ""
                        : value.tls.reality_public_key,
                      reality_short_id: enabled
                        ? ""
                        : value.tls.reality_short_id,
                      ech: { ...defaultProtocolSettings.tls.ech, enabled },
                    },
                  });
                }}
              />
              启用 ECH
            </label>
            {value.tls.ech.enabled && (
              <EchFields
                value={value}
                onChange={onChange}
                generating={generating === "ech"}
                onGenerate={(publicName) => {
                  void generate("ech", { publicName });
                }}
              />
            )}
          </div>
        )}
        {transportSupported && (
          <div className="form-grid">
            <Field label="传输协议">
              <select
                value={value.transport.kind}
                onChange={(event) => {
                  const kind = event.target
                    .value as ProtocolSettings["transport"]["kind"];
                  onChange(
                    changeTransport(
                      value,
                      kind,
                      type !== "vless" || realityEnabled,
                    ),
                  );
                }}
              >
                <option value="tcp">TCP</option>
                <option value="ws" disabled={realityEnabled}>
                  WebSocket
                </option>
                <option value="grpc" disabled={realityEnabled}>
                  gRPC
                </option>
                <option
                  value="h2"
                  disabled={
                    realityEnabled ||
                    (managedKernel && value.node.kernel_type === "xray")
                  }
                >
                  HTTP/2
                </option>
                <option value="httpupgrade" disabled={realityEnabled}>
                  HTTPUpgrade
                </option>
                <option
                  value="xhttp"
                  disabled={
                    managedKernel && value.node.kernel_type === "singbox"
                  }
                >
                  XHTTP
                </option>
              </select>
            </Field>
            {["ws", "httpupgrade", "xhttp", "h2"].includes(
              value.transport.kind,
            ) && (
              <>
                <Field
                  label={
                    value.transport.kind === "ws"
                      ? "WebSocket 路径"
                      : "HTTP 传输路径"
                  }
                  hint={
                    value.transport.kind === "httpupgrade"
                      ? "使用普通路径，不支持查询参数或百分号编码。"
                      : value.transport.kind === "ws"
                        ? "含查询参数的线路不会出现在 Sing-box 订阅中；Early Data 请使用下方字段。"
                        : value.transport.kind === "h2"
                          ? "使用普通路径，不支持查询参数或百分号编码。"
                          : "含查询参数的线路仅提供通用 URI，不会出现在 Clash/Mihomo 订阅中。"
                  }
                >
                  <Input
                    value={value.transport.path}
                    onChange={(event) =>
                      onChange({
                        ...value,
                        transport: {
                          ...value.transport,
                          path: event.target.value,
                        },
                      })
                    }
                    maxLength={1024}
                    placeholder="/"
                  />
                </Field>
                {value.transport.kind === "h2" ? (
                  <Field
                    label="HTTP/2 Host 列表"
                    hint="每行一个主机名，最多 16 个；留空使用连接地址。"
                  >
                    <textarea
                      rows={3}
                      value={value.transport.hosts.join("\n")}
                      onChange={(event) =>
                        onChange({
                          ...value,
                          transport: {
                            ...value.transport,
                            hosts: event.target.value
                              ? event.target.value.split("\n")
                              : [],
                          },
                        })
                      }
                      placeholder={"front.example.com\ncdn.example.com"}
                      spellCheck={false}
                    />
                  </Field>
                ) : (
                  <Field
                    label={
                      value.transport.kind === "ws"
                        ? "WebSocket Host"
                        : "HTTP Host"
                    }
                  >
                    <Input
                      value={value.transport.host}
                      onChange={(event) =>
                        onChange({
                          ...value,
                          transport: {
                            ...value.transport,
                            host: event.target.value,
                          },
                        })
                      }
                      maxLength={253}
                    />
                  </Field>
                )}
              </>
            )}
            {value.transport.kind === "ws" && (
              <Field label="Early Data 字节数" hint="0 表示关闭，最大 4096。">
                <Input
                  type="number"
                  min={0}
                  max={4096}
                  step={1}
                  value={value.transport.max_early_data}
                  onChange={(event) => {
                    const size = Number(event.target.value);
                    onChange({
                      ...value,
                      transport: {
                        ...value.transport,
                        max_early_data: size,
                        early_data_header_name:
                          size > 0 ? "Sec-WebSocket-Protocol" : "",
                      },
                    });
                  }}
                />
              </Field>
            )}
            {value.transport.kind === "h2" && (
              <p className="tiny muted span-2">
                节点需使用 Sing-box，启用 TLS 和 h2 ALPN。
              </p>
            )}
            {value.transport.kind === "xhttp" && (
              <Field
                label="XHTTP 模式"
                hint={
                  type === "vless"
                    ? "Reality XHTTP 使用 h2，不支持独立下载或 Vision。"
                    : "VMess、Trojan 使用 Xray 通用 URI。启用 TLS 时 ALPN 可填 h2 或留空。"
                }
              >
                <select
                  value={value.transport.mode}
                  onChange={(event) =>
                    onChange({
                      ...value,
                      transport: {
                        ...value.transport,
                        mode: event.target
                          .value as ProtocolSettings["transport"]["mode"],
                      },
                    })
                  }
                >
                  <option value="auto">auto</option>
                  <option value="packet-up">packet-up</option>
                  <option value="stream-up">stream-up</option>
                  <option value="stream-one">stream-one</option>
                </select>
              </Field>
            )}
            {value.transport.kind === "grpc" && (
              <Field label="gRPC 服务名称">
                <Input
                  value={value.transport.service_name}
                  onChange={(event) =>
                    onChange({
                      ...value,
                      transport: {
                        ...value.transport,
                        service_name: event.target.value,
                      },
                    })
                  }
                  maxLength={128}
                />
              </Field>
            )}
            {type === "vless" && (
              <Field label="流控">
                <select
                  value={value.flow}
                  disabled={
                    !value.tls.enabled ||
                    value.transport.kind !== "tcp" ||
                    value.multiplex.enabled
                  }
                  onChange={(event) =>
                    onChange({
                      ...value,
                      flow: event.target.value as ProtocolSettings["flow"],
                    })
                  }
                >
                  <option value="">不启用</option>
                  <option value="xtls-rprx-vision">xtls-rprx-vision</option>
                </select>
              </Field>
            )}
          </div>
        )}
        {type === "vless" && (
          <div className="stack">
            <label className="check-row">
              <input
                type="checkbox"
                checked={value.encryption.enabled}
                disabled={!canUseEncryption && !value.encryption.enabled}
                onChange={(event) => {
                  setNotice("");
                  onChange({
                    ...value,
                    ...(event.target.checked &&
                    value.node.kernel_type === "singbox"
                      ? { node: { ...value.node, kernel_type: "xray" } }
                      : {}),
                    encryption: {
                      enabled: event.target.checked,
                      encryption: "",
                      decryption: "",
                    },
                  });
                }}
              />
              启用 VLESS 新加密
            </label>
            {value.encryption.enabled && (
              <VlessEncryptionFields
                value={value}
                onChange={onChange}
                generating={generating === "vless"}
                onGenerate={(keyTypes) => {
                  void generate("vless", { keyTypes });
                }}
              />
            )}
          </div>
        )}
        {["vless", "trojan"].includes(type) && (
          <div className="stack">
            {realityEnabled && (
              <>
                <Alert kind="info">私钥和握手目标端口用于节点端。</Alert>
                <div>
                  <Button
                    loading={generating === "reality"}
                    variant="secondary"
                    onClick={() => {
                      void generate("reality");
                    }}
                  >
                    生成 Reality 密钥对
                  </Button>
                </div>
                <div className="form-grid">
                  <Field label="Reality 私钥">
                    <Input
                      type="password"
                      value={value.reality_private_key}
                      onChange={(event) =>
                        onChange({
                          ...value,
                          reality_private_key: event.target.value,
                        })
                      }
                      autoComplete="new-password"
                      maxLength={128}
                      required
                    />
                  </Field>
                  <Field
                    label="Reality 握手目标端口"
                    hint="握手目标为上方 SNI 域名与此端口，仅下发节点端，默认 443。"
                  >
                    <Input
                      type="number"
                      min={1}
                      max={65535}
                      required
                      value={value.reality_server_port}
                      onChange={(event) =>
                        onChange({
                          ...value,
                          reality_server_port: Number(event.target.value),
                        })
                      }
                    />
                  </Field>
                  <Field label="Reality 公钥">
                    <Input
                      value={value.tls.reality_public_key}
                      onChange={(event) =>
                        tls({ reality_public_key: event.target.value })
                      }
                      spellCheck={false}
                      maxLength={128}
                      required
                    />
                  </Field>
                  <Field label="Reality Short ID">
                    <Input
                      value={value.tls.reality_short_id}
                      onChange={(event) =>
                        tls({ reality_short_id: event.target.value })
                      }
                      maxLength={16}
                      pattern="(?:[0-9a-fA-F]{2}){0,8}"
                    />
                  </Field>
                </div>
              </>
            )}
          </div>
        )}
        {["vmess", "vless", "trojan"].includes(type) && (
          <MultiplexFields
            value={value.multiplex}
            onChange={(multiplex) => onChange({ ...value, multiplex })}
            disabled={disabled || !canUseMux}
          />
        )}
        {type === "hysteria2" && (
          <>
            {xrayHysteria && (
              <p className="tiny muted">
                Xboard-node 的 Xray Hysteria2 入站使用
                h3，支持基础协议和端口跳跃。
              </p>
            )}
            <div className="form-grid">
              <Field
                label="Hysteria2 公网跳跃端口"
                hint="留空关闭。所填 UDP 端口需转发到节点监听端口。"
              >
                <Input
                  value={value.hysteria2.ports}
                  maxLength={383}
                  placeholder="443,20000-21000"
                  onChange={(event) =>
                    onChange({
                      ...value,
                      hysteria2: {
                        ...value.hysteria2,
                        ports: event.target.value,
                        hop_interval: event.target.value
                          ? value.hysteria2.hop_interval
                          : 30,
                      },
                    })
                  }
                />
              </Field>
              <Field
                label="Hysteria2 跳跃间隔（秒）"
                hint="5–86400 秒，默认 30 秒。"
              >
                <Input
                  type="number"
                  min={5}
                  max={86400}
                  step={1}
                  required
                  disabled={!value.hysteria2.ports}
                  value={value.hysteria2.hop_interval}
                  onChange={(event) =>
                    onChange({
                      ...value,
                      hysteria2: {
                        ...value.hysteria2,
                        hop_interval: Number(event.target.value),
                      },
                    })
                  }
                />
              </Field>
            </div>
            <div className="form-grid">
              <Field
                label="Hysteria2 上行带宽（Mbps）"
                hint="0 表示自动估算，可按实际带宽填写。"
              >
                <Input
                  type="number"
                  min={0}
                  max={100000}
                  step={1}
                  value={value.hysteria2.up_mbps}
                  onChange={(event) =>
                    onChange({
                      ...value,
                      hysteria2: {
                        ...value.hysteria2,
                        up_mbps: Number(event.target.value),
                      },
                    })
                  }
                  required
                />
              </Field>
              <Field
                label="Hysteria2 下行带宽（Mbps）"
                hint="0 表示自适应，不指定固定带宽。"
              >
                <Input
                  type="number"
                  min={0}
                  max={100000}
                  step={1}
                  value={value.hysteria2.down_mbps}
                  onChange={(event) =>
                    onChange({
                      ...value,
                      hysteria2: {
                        ...value.hysteria2,
                        down_mbps: Number(event.target.value),
                      },
                    })
                  }
                  required
                />
              </Field>
            </div>
            <label className="check-row">
              <input
                type="checkbox"
                checked={value.hysteria2.obfs.enabled}
                disabled={xrayHysteria && !value.hysteria2.obfs.enabled}
                onChange={(event) =>
                  onChange({
                    ...value,
                    hysteria2: {
                      ...value.hysteria2,
                      obfs: {
                        enabled: event.target.checked,
                        password: event.target.checked
                          ? value.hysteria2.obfs.password
                          : "",
                      },
                    },
                  })
                }
              />
              启用 Salamander 混淆
            </label>
            {value.hysteria2.obfs.enabled && (
              <Field
                label="Hysteria2 混淆密码"
                hint="必须与节点端 Salamander 混淆密码保持一致。"
              >
                <Input
                  type="password"
                  value={value.hysteria2.obfs.password}
                  onChange={(event) =>
                    onChange({
                      ...value,
                      hysteria2: {
                        ...value.hysteria2,
                        obfs: {
                          ...value.hysteria2.obfs,
                          password: event.target.value,
                        },
                      },
                    })
                  }
                  required
                  autoComplete="new-password"
                  maxLength={256}
                />
              </Field>
            )}
          </>
        )}
        {type === "tuic" && (
          <div className="form-grid">
            <Field label="拥塞控制">
              <select
                value={value.tuic.congestion_control}
                onChange={(event) =>
                  onChange({
                    ...value,
                    tuic: {
                      ...value.tuic,
                      congestion_control: event.target
                        .value as ProtocolSettings["tuic"]["congestion_control"],
                    },
                  })
                }
              >
                <option value="bbr">BBR</option>
                <option value="cubic">CUBIC</option>
                <option value="new_reno">New Reno</option>
              </select>
            </Field>
            <Field label="UDP中继模式" hint="Native 使用数据报，QUIC 使用流。">
              <select
                value={value.tuic.udp_relay_mode}
                onChange={(event) =>
                  onChange({
                    ...value,
                    tuic: {
                      ...value.tuic,
                      udp_relay_mode: event.target
                        .value as ProtocolSettings["tuic"]["udp_relay_mode"],
                    },
                  })
                }
              >
                <option value="native">Native · 数据报</option>
                <option value="quic">QUIC · 流转发</option>
              </select>
            </Field>
          </div>
        )}
        {type === "tuic" && (
          <TuicClientFields
            value={value.tuic}
            onChange={(tuic) => onChange({ ...value, tuic })}
          />
        )}
      </fieldset>
      {value.transport.kind === "xhttp" && (
        <XhttpAdvancedFields
          value={value.transport}
          onChange={(transport) => onChange({ ...value, transport })}
          disabled={locked || advanced}
          onEditing={(editing) => {
            setXhttpEditing(editing);
            onLock(editing);
          }}
        />
      )}
      {advanced && (
        <div className="stack">
          <Alert kind="info">点击应用，将 JSON 中的配置填入表单。</Alert>
          <Field label="协议配置（JSON）">
            <textarea
              className="json-editor"
              spellCheck={false}
              value={json}
              onChange={(event) => setJson(event.target.value)}
              rows={18}
            />
          </Field>
          <div className="row-wrap">
            <Button variant="secondary" onClick={applyJson}>
              应用 JSON 到表单
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setAdvanced(false);
                onLock(false);
                setError("");
              }}
            >
              取消 JSON 编辑
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
