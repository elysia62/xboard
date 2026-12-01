import type { ProtocolSettings } from "@xboard/api-client";
import { sip003Settings } from "@xboard/contracts";
import { Field, Input } from "@xboard/ui";

export function Sip003Fields({
  value,
  onChange,
  disabled,
}: {
  value: ProtocolSettings["sip003"];
  onChange: (value: ProtocolSettings["sip003"]) => void;
  disabled: boolean;
}) {
  return (
    <fieldset className="protocol-fields stack" disabled={disabled}>
      <legend>SIP003 传输</legend>
      <label className="check">
        <input
          type="checkbox"
          checked={value.enabled}
          onChange={(event) =>
            onChange(
              event.target.checked
                ? { ...sip003Settings.parse({}), enabled: true }
                : sip003Settings.parse({}),
            )
          }
        />
        启用 SIP003 WebSocket
      </label>
      {value.enabled && (
        <>
          <Field
            label="SIP003 Host"
            hint="WebSocket Host 与 WSS 证书服务器名称；填写 ASCII 域名或 IP，不含端口。"
          >
            <Input
              value={value.host}
              onChange={(event) =>
                onChange({ ...value, host: event.target.value })
              }
              maxLength={253}
              required
              autoComplete="off"
              spellCheck={false}
              placeholder="ws.example.com"
            />
          </Field>
          <Field
            label="SIP003 路径"
            hint="以 / 开头的普通 ASCII 路径，不支持查询参数、百分号编码或片段。"
          >
            <Input
              value={value.path}
              onChange={(event) =>
                onChange({ ...value, path: event.target.value })
              }
              maxLength={1024}
              required
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <label className="check">
            <input
              type="checkbox"
              checked={value.tls}
              onChange={(event) =>
                onChange({ ...value, tls: event.target.checked })
              }
            />
            使用 WSS（验证证书）
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={value.mux}
              onChange={(event) =>
                onChange({ ...value, mux: event.target.checked })
              }
            />
            启用 SIP003 多路复用
          </label>
          <p className="tiny muted">
            节点端需支持 v2ray-plugin WebSocket/WSS。证书在节点端配置。支持
            Mihomo、Sing-box 与通用 URI；其它客户端格式会跳过此线路。
          </p>
          <p className="tiny muted">
            SIP003 仅封装 TCP；UDP 使用相同端口的原生 Shadowsocks，不经过
            WebSocket 或 WSS。
          </p>
        </>
      )}
    </fieldset>
  );
}
