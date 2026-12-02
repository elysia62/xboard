import { useState } from "react";
import type { ProtocolSettings } from "@xboard/api-client";
import {
  parseVlessConfig,
  VLESS_CONFIG_MAX_LENGTH,
  VLESS_MAX_KEYS,
  type VlessKeyType,
} from "@xboard/contracts";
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
        加密 TLS 握手中的服务器名称，需要节点与客户端支持 ECH。
      </p>
      <div className="form-grid">
        <Field label="ECH 公共域名" hint="用于生成密钥，留空使用 SNI。">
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
          hint="通过 DNS 获取配置时使用，留空使用 SNI。"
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
        hint="支持 PEM 或 Base64。留空使用 DNS，订阅模板需配置解析器。"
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
          {value.ech_private_key || value.ech_key_path
            ? "已配置 ECH 服务端密钥"
            : "未配置 ECH 服务端密钥"}
        </span>
        <Button variant="ghost" onClick={() => setShowKey(!showKey)}>
          {showKey ? "收起 ECH 服务端密钥" : "编辑 ECH 服务端密钥"}
        </Button>
      </div>
      {showKey && (
        <div className="stack">
          <Field
            label="ECH 服务端密钥"
            hint="ECH KEYS PEM，与下方文件路径二选一。仅用于受认证的节点配置。"
          >
            <textarea
              className="json-editor"
              rows={6}
              value={value.ech_private_key}
              onChange={(event) =>
                onChange({
                  ...value,
                  ech_private_key: event.target.value,
                  ech_key_path: "",
                })
              }
              spellCheck={false}
              autoComplete="off"
              maxLength={16384}
              placeholder="-----BEGIN ECH KEYS-----"
            />
          </Field>
          <Field
            label="ECH 服务端密钥文件"
            hint="填写节点上的绝对路径，与内联密钥二选一。文件需预先放置在节点机器。"
          >
            <Input
              value={value.ech_key_path}
              onChange={(event) =>
                onChange({
                  ...value,
                  ech_key_path: event.target.value,
                  ech_private_key: "",
                })
              }
              maxLength={4096}
              autoComplete="off"
              spellCheck={false}
              placeholder="/etc/xboard/ech.pem"
            />
          </Field>
        </div>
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
  onGenerate: (keyTypes: VlessKeyType[]) => void;
}) {
  const [showKey, setShowKey] = useState(false);
  const [keyTypes, setKeyTypes] = useState<VlessKeyType[]>(
    () =>
      parseVlessConfig(value.encryption.encryption, "client")?.keyTypes ?? [
        "x25519",
      ],
  );
  const update = (patch: Partial<ProtocolSettings["encryption"]>) =>
    onChange({ ...value, encryption: { ...value.encryption, ...patch } });
  return (
    <div className="stack">
      <p className="tiny muted">
        使用 VLESS 新加密，需要节点端支持 mlkem768x25519plus。当前提供 Mihomo
        配置与通用 URI，Sing-box 和其它专用格式会跳过此线路。
      </p>
      <Field label="生成密钥对数" hint="默认生成 native、0-RTT 和 600 秒票据。">
        <select
          value={keyTypes.length}
          onChange={(event) => {
            const count = Number(event.target.value);
            setKeyTypes((current) =>
              Array.from(
                { length: count },
                (_, index) => current[index] ?? "x25519",
              ),
            );
          }}
        >
          {Array.from({ length: VLESS_MAX_KEYS }, (_, i) => (
            <option key={i + 1} value={i + 1}>
              {i + 1}
            </option>
          ))}
        </select>
      </Field>
      <div className="form-grid">
        {keyTypes.map((keyType, index) => (
          <Field key={index} label={`第 ${index + 1} 对认证密钥类型`}>
            <select
              value={keyType}
              onChange={(event) => {
                const next = event.target.value as VlessKeyType;
                setKeyTypes((current) => current.with(index, next));
              }}
            >
              <option value="x25519">X25519</option>
              <option value="mlkem768">ML-KEM-768</option>
            </select>
          </Field>
        ))}
      </div>
      <div>
        <Button
          variant="secondary"
          loading={generating}
          onClick={() => onGenerate(keyTypes)}
        >
          生成 VLESS 加密配置
        </Button>
      </div>
      <Field
        label="VLESS 客户端加密配置"
        hint="可粘贴已有配置。填充段位于公钥前，公钥顺序须与服务端私钥一致。"
      >
        <textarea
          className="json-editor"
          rows={3}
          value={value.encryption.encryption}
          onChange={(event) => update({ encryption: event.target.value })}
          spellCheck={false}
          autoComplete="off"
          maxLength={VLESS_CONFIG_MAX_LENGTH}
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
          hint="可独立设置服务端填充。私钥仅下发给已认证的节点。"
        >
          <textarea
            className="json-editor"
            rows={3}
            value={value.encryption.decryption}
            onChange={(event) => update({ decryption: event.target.value })}
            spellCheck={false}
            autoComplete="off"
            maxLength={VLESS_CONFIG_MAX_LENGTH}
            required
            placeholder="mlkem768x25519plus.native.600s.…"
          />
        </Field>
      )}
    </div>
  );
}
