import type { ProtocolSettings } from "@xboard/api-client";
import { useId } from "react";
import { Button, Field, Input } from "@xboard/ui";

export function TuicClientFields({
  value,
  onChange,
}: {
  value: ProtocolSettings["tuic"];
  onChange: (value: ProtocolSettings["tuic"]) => void;
}) {
  return (
    <section className="stack" aria-label="TUIC 客户端参数">
      <h4>TUIC 客户端参数</h4>
      <Field
        label="TUIC 心跳间隔（秒）"
        hint="客户端定期发送心跳，默认 10 秒。"
      >
        <Input
          type="number"
          min={1}
          max={86400}
          step={1}
          required
          value={value.heartbeat.slice(0, -1)}
          onChange={(event) =>
            onChange({ ...value, heartbeat: `${event.target.value}s` })
          }
        />
      </Field>
      <label className="check-row">
        <input
          type="checkbox"
          checked={value.zero_rtt_handshake}
          onChange={(event) =>
            onChange({ ...value, zero_rtt_handshake: event.target.checked })
          }
        />
        启用 TUIC 0-RTT 握手
      </label>
      <p className="tiny muted">
        0-RTT 可减少重连延迟，但存在重放风险；默认关闭。
      </p>
    </section>
  );
}

export function AnyTlsClientFields({
  value,
  onChange,
}: {
  value: ProtocolSettings["anytls"];
  onChange: (value: ProtocolSettings["anytls"]) => void;
}) {
  return (
    <section className="stack" aria-label="AnyTLS 客户端参数">
      <h4>AnyTLS 客户端参数</h4>
      <div className="form-grid">
        <Field label="空闲会话检查间隔（秒）">
          <Input
            type="number"
            min={1}
            max={86400}
            step={1}
            required
            value={value.idle_session_check_interval.slice(0, -1)}
            onChange={(event) =>
              onChange({
                ...value,
                idle_session_check_interval: `${event.target.value}s`,
              })
            }
          />
        </Field>
        <Field label="空闲会话超时（秒）">
          <Input
            type="number"
            min={1}
            max={86400}
            step={1}
            required
            value={value.idle_session_timeout.slice(0, -1)}
            onChange={(event) =>
              onChange({
                ...value,
                idle_session_timeout: `${event.target.value}s`,
              })
            }
          />
        </Field>
        <Field label="最少保留空闲会话" hint="默认 0，不保留额外空闲会话。">
          <Input
            type="number"
            min={0}
            max={1024}
            step={1}
            required
            value={value.min_idle_session}
            onChange={(event) =>
              onChange({
                ...value,
                min_idle_session: Number(event.target.value),
              })
            }
          />
        </Field>
      </div>
    </section>
  );
}

const anyTlsPaddingScheme = [
  "stop=8",
  "0=30-30",
  "1=100-400",
  "2=400-500,c,500-1000,c,500-1000,c,500-1000,c,500-1000",
  "3=9-9,500-1000",
  "4=500-1000",
  "5=500-1000",
  "6=500-1000",
  "7=500-1000",
];
export function AnyTlsPaddingField({
  value,
  onChange,
}: {
  value: string[];
  onChange: (lines: string[]) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <div className="row-between">
        <label htmlFor={id}>填充方案</label>
        <Button
          variant="ghost"
          onClick={() => onChange([...anyTlsPaddingScheme])}
        >
          使用默认方案
        </Button>
      </div>
      <textarea
        id={id}
        rows={5}
        spellCheck={false}
        value={value.join("\n")}
        placeholder="选择填充方案"
        aria-describedby={id + "-help"}
        onChange={(event) =>
          onChange(event.target.value ? event.target.value.split("\n") : [])
        }
      />
      <small id={id + "-help"}>
        用于混淆流量特征的填充方案，每行一条规则。
      </small>
    </div>
  );
}
