import type { ProtocolSettings } from "@xboard/api-client";
import { Field, Input } from "@xboard/ui";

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
      <p className="tiny muted">
        用于客户端连接；不支持这些选项的格式将跳过该节点。
      </p>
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
      <p className="tiny muted">设置客户端空闲会话池。</p>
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
