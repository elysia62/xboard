import { multiplexSettings, type MultiplexSettings } from "@xboard/contracts";
import { Field, Input } from "@xboard/ui";

export function MultiplexFields({
  value,
  onChange,
  disabled,
}: {
  value: MultiplexSettings;
  onChange: (value: MultiplexSettings) => void;
  disabled: boolean;
}) {
  return (
    <fieldset className="protocol-fields stack" disabled={disabled}>
      <legend>通用多路复用</legend>
      <label className="check">
        <input
          type="checkbox"
          checked={value.enabled}
          onChange={(e) =>
            onChange({
              ...multiplexSettings.parse({}),
              enabled: e.target.checked,
            })
          }
        />
        启用 multiplex
      </label>
      {value.enabled && (
        <>
          <p className="tiny muted">
            通过单条 TCP 连接传输多个流，降低握手延迟
          </p>
          <div className="form-grid">
            <Field label="复用协议">
              <select
                value={value.protocol}
                onChange={(e) =>
                  onChange({
                    ...value,
                    protocol: e.target.value as MultiplexSettings["protocol"],
                  })
                }
              >
                {["yamux", "smux", "h2mux"].map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </Field>
            {(
              [
                ["max_connections", "最大连接数", 1024],
                ["min_streams", "最小流数", 65535],
                ["max_streams", "最大流数", 65535],
              ] as const
            ).map(([key, label, max]) => (
              <Field
                key={key}
                label={label}
                hint="0 使用客户端默认；最小流数须配合最大连接数；最大流数与另外两项互斥。"
              >
                <Input
                  type="number"
                  min={0}
                  max={max}
                  step={1}
                  required
                  disabled={value.brutal.enabled}
                  value={value[key]}
                  onChange={(e) =>
                    onChange({ ...value, [key]: Number(e.target.value) })
                  }
                />
              </Field>
            ))}
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={value.padding}
              onChange={(e) =>
                onChange({ ...value, padding: e.target.checked })
              }
            />
            启用填充（节点将拒绝未填充的复用连接）
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={value.brutal.enabled}
              onChange={(e) =>
                onChange({
                  ...value,
                  ...(e.target.checked
                    ? { max_connections: 0, min_streams: 0, max_streams: 0 }
                    : {}),
                  brutal: {
                    enabled: e.target.checked,
                    up_mbps: 0,
                    down_mbps: 0,
                  },
                })
              }
            />
            启用 TCP Brutal
          </label>
          {value.brutal.enabled && (
            <>
              <p className="tiny muted">
                节点需安装 Brutal 内核模块。请按用户上传和下载方向填写带宽。
              </p>
              <div className="form-grid">
                {(
                  [
                    ["up_mbps", "用户上传带宽（Mbps）"],
                    ["down_mbps", "用户下载带宽（Mbps）"],
                  ] as const
                ).map(([key, label]) => (
                  <Field key={key} label={label}>
                    <Input
                      type="number"
                      min={1}
                      max={100000}
                      step={1}
                      required
                      value={value.brutal[key]}
                      onChange={(e) =>
                        onChange({
                          ...value,
                          brutal: {
                            ...value.brutal,
                            [key]: Number(e.target.value),
                          },
                        })
                      }
                    />
                  </Field>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </fieldset>
  );
}
