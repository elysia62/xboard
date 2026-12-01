import type { ProtocolSettings } from "@xboard/api-client";
import { Alert, Field } from "@xboard/ui";

export function MieruFields({
  value,
  onChange,
}: {
  value: ProtocolSettings["mieru"];
  onChange: (value: ProtocolSettings["mieru"]) => void;
}) {
  return (
    <>
      <Alert kind="info">
        Mieru 使用自身加密协议，无需 TLS 证书。用户名与密码随用户订阅凭据下发；
        节点端需要支持 Mieru。订阅仅输出到支持该协议的 Mihomo
        客户端，其它格式会跳过此线路。
      </Alert>
      <Field
        label="Mieru 传输"
        hint="必须与节点端监听的传输方式一致；这是 Mieru 自身的 TCP / UDP 传输。"
      >
        <select
          value={value.transport}
          onChange={(event) =>
            onChange({
              ...value,
              transport: event.target.value as "TCP" | "UDP",
            })
          }
        >
          <option value="TCP">TCP</option>
          <option value="UDP">UDP</option>
        </select>
      </Field>
      <Field
        label="流量特征编码"
        hint="使用官方 Mieru 生成的标准 Base64 编码，与节点端保持一致；不接受 JSON。最多 4096 个字符。"
      >
        <textarea
          value={value.traffic_pattern}
          onChange={(event) =>
            onChange({ ...value, traffic_pattern: event.target.value })
          }
          rows={4}
          maxLength={4096}
          autoComplete="off"
          spellCheck={false}
          placeholder="粘贴 Mieru 生成的 Base64 编码，留空使用内核默认值"
        />
      </Field>
    </>
  );
}
