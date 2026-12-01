import { useState } from "react";
import type { ProtocolSettings } from "@xboard/api-client";
import { Button, Field, Input } from "@xboard/ui";

/** Public ECH settings and the node-only key stay separate throughout editing. */
export function EchFields({
  value,
  onChange,
  generating,
  onGenerate,
}: {
  value: ProtocolSettings;
  onChange: (value: ProtocolSettings) => void;
  generating: boolean;
  onGenerate: (publicName: string) => void;
}) {
  const [publicName, setPublicName] = useState("");
  const [showKey, setShowKey] = useState(false);
  const ech = value.tls.ech;
  const update = (patch: Partial<ProtocolSettings["tls"]["ech"]>) =>
    onChange({ ...value, tls: { ...value.tls, ech: { ...ech, ...patch } } });
  return (
    <div className="stack">
      <p className="tiny muted">
        ECH 加密 TLS 握手中的服务器名称。节点与客户端都需支持
        ECH，证书验证保持开启。 不支持的订阅格式会跳过此线路。
      </p>
      <div className="form-grid">
        <Field
          label="ECH 公共域名"
          hint="用于生成新密钥；留空使用上面的 TLS 服务器名称。生成结果先填入草稿，保存节点后生效。"
        >
          <Input
            value={publicName}
            onChange={(event) => setPublicName(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            maxLength={253}
            placeholder={value.tls.server_name || "public.example.com"}
          />
        </Field>
        <Field
          label="ECH 查询域名"
          hint="通过 DNS HTTPS 记录获取配置时使用；留空使用 TLS 服务器名称。静态配置可留空。"
        >
          <Input
            value={ech.query_server_name}
            onChange={(event) =>
              update({ query_server_name: event.target.value })
            }
            autoComplete="off"
            spellCheck={false}
            maxLength={253}
            placeholder="可选"
          />
        </Field>
      </div>
      <div>
        <Button
          variant="secondary"
          loading={generating}
          disabled={!(publicName.trim() || value.tls.server_name)}
          onClick={() => onGenerate(publicName.trim() || value.tls.server_name)}
        >
          生成 ECH 密钥对
        </Button>
      </div>
      <Field
        label="ECH 客户端配置"
        hint="粘贴 ECH CONFIGS PEM 或 Base64；静态配置需要对应的服务端密钥。留空使用 DNS 查询，并需在对应订阅模板中配置 DNS 解析器，否则该格式会跳过线路。"
      >
        <textarea
          className="json-editor"
          rows={5}
          value={ech.config}
          onChange={(event) => update({ config: event.target.value })}
          spellCheck={false}
          autoComplete="off"
          maxLength={16384}
          placeholder="-----BEGIN ECH CONFIGS-----"
        />
      </Field>
      <div className="row-wrap">
        <span className="tiny muted">
          {value.ech_private_key
            ? "已配置 ECH 服务端密钥"
            : "未配置 ECH 服务端密钥"}
        </span>
        <Button variant="ghost" onClick={() => setShowKey(!showKey)}>
          {showKey ? "收起 ECH 服务端密钥" : "编辑 ECH 服务端密钥"}
        </Button>
      </div>
      {showKey && (
        <Field
          label="ECH 服务端密钥"
          hint="ECH KEYS PEM，仅用于受认证的节点配置。通过外部代理终止 TLS 且使用 DNS 配置时可留空。"
        >
          <textarea
            className="json-editor"
            rows={6}
            value={value.ech_private_key}
            onChange={(event) =>
              onChange({ ...value, ech_private_key: event.target.value })
            }
            spellCheck={false}
            autoComplete="off"
            maxLength={16384}
            placeholder="-----BEGIN ECH KEYS-----"
          />
        </Field>
      )}
    </div>
  );
}

export function VlessEncryptionFields({
  value,
  onChange,
  generating,
  onGenerate,
}: {
  value: ProtocolSettings;
  onChange: (value: ProtocolSettings) => void;
  generating: boolean;
  onGenerate: () => void;
}) {
  const [showKey, setShowKey] = useState(false);
  const update = (patch: Partial<ProtocolSettings["encryption"]>) =>
    onChange({ ...value, encryption: { ...value.encryption, ...patch } });
  return (
    <div className="stack">
      <p className="tiny muted">
        使用 VLESS 新加密，需要节点端支持 mlkem768x25519plus。当前提供 Mihomo
        配置与通用 URI，Sing-box 和其它专用格式会跳过此线路。
      </p>
      <p className="tiny muted">
        生成按钮使用 native、0-RTT 和 600
        秒会话票据；其它受支持的组合可粘贴已有配置。
      </p>
      <div>
        <Button variant="secondary" loading={generating} onClick={onGenerate}>
          生成 VLESS 加密配置
        </Button>
      </div>
      <Field
        label="VLESS 客户端加密配置"
        hint="包含客户端使用的公钥。可粘贴已有 encryption；须与服务端 decryption 匹配。"
      >
        <textarea
          className="json-editor"
          rows={3}
          value={value.encryption.encryption}
          onChange={(event) => update({ encryption: event.target.value })}
          spellCheck={false}
          autoComplete="off"
          maxLength={256}
          required
          placeholder="mlkem768x25519plus.native.0rtt.…"
        />
      </Field>
      <div className="row-wrap">
        <span className="tiny muted">
          {value.encryption.decryption
            ? "已配置 VLESS 服务端解密参数"
            : "未配置 VLESS 服务端解密参数"}
        </span>
        <Button variant="ghost" onClick={() => setShowKey(!showKey)}>
          {showKey ? "收起 VLESS 服务端解密配置" : "编辑 VLESS 服务端解密配置"}
        </Button>
      </div>
      {showKey && (
        <Field
          label="VLESS 服务端解密配置"
          hint="decryption 包含私钥，仅用于受认证的节点下发，不进入订阅和浏览器预览。"
        >
          <textarea
            className="json-editor"
            rows={3}
            value={value.encryption.decryption}
            onChange={(event) => update({ decryption: event.target.value })}
            spellCheck={false}
            autoComplete="off"
            maxLength={256}
            required
            placeholder="mlkem768x25519plus.native.600s.…"
          />
        </Field>
      )}
    </div>
  );
}
