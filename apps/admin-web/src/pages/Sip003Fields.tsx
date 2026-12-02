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
      <legend>插件</legend>
      <label className="check-row">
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
        v2ray-plugin (WebSocket)
      </label>
      {value.enabled && (
        <>
          <Field label="Host">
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
          <Field label="路径">
            <Input
              value={value.path}
              onChange={(event) =>
                onChange({ ...value, path: event.target.value })
              }
              maxLength={1024}
              required
              autoComplete="off"
              spellCheck={false}
              placeholder="/"
            />
          </Field>
          <label className="check-row">
            <input
              type="checkbox"
              checked={value.tls}
              onChange={(event) =>
                onChange({ ...value, tls: event.target.checked })
              }
            />
            TLS
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={value.mux}
              onChange={(event) =>
                onChange({ ...value, mux: event.target.checked })
              }
            />
            多路复用
          </label>
          <p className="tiny muted">
            节点需安装 v2ray-plugin{value.tls ? "，并配置 TLS 证书" : ""}。
          </p>
        </>
      )}
    </fieldset>
  );
}
