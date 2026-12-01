import { useState } from "react";
import type { ProtocolSettings } from "@xboard/api-client";
import { transportSettings } from "@xboard/contracts";
import { Alert, Button, Field, messageOf } from "@xboard/ui";

export function XhttpAdvancedFields({
  value,
  onChange,
  disabled,
  onEditing,
}: {
  value: ProtocolSettings["transport"];
  onChange: (value: ProtocolSettings["transport"]) => void;
  disabled: boolean;
  onEditing: (editing: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const fields = Object.keys(value.extra);
  const finish = () => {
    setEditing(false);
    setError("");
    onEditing(false);
  };
  const apply = () => {
    setError("");
    try {
      const parsed = transportSettings.parse({
        ...value,
        extra: JSON.parse(draft),
      });
      onChange(parsed);
      finish();
    } catch (error) {
      setError(messageOf(error));
    }
  };
  return (
    <fieldset className="protocol-fields stack" disabled={disabled}>
      <div className="row-between">
        <div>
          <h3>XHTTP 高级选项</h3>
          <p className="tiny muted">
            填充、请求头、连接复用与独立下载连接。使用 Xray extra 的字段名称。
          </p>
        </div>
        {!editing && (
          <Button
            variant="secondary"
            onClick={() => {
              setDraft(JSON.stringify(value.extra, null, 2));
              setEditing(true);
              setError("");
              onEditing(true);
            }}
          >
            编辑 XHTTP 高级选项
          </Button>
        )}
      </div>
      <p className="tiny muted">
        这些参数会进入用户订阅；请勿填写服务端私钥或管理凭据。客户端不能表达的组合会跳过该线路。
      </p>
      <p className="tiny muted">
        独立下载不继承上传参数。下载填充默认 100-1000，noGRPCHeader 默认 false；
        这两项与上传不一致时仅提供通用 URI。填充值 0 表示使用默认范围。
      </p>
      {editing ? (
        <>
          <Field
            label="XHTTP extra（JSON）"
            hint="只接受受支持的字段和有序范围。应用会校验并规范化；保存节点后生效。独立下载连接不能使用 stream-one 模式。下载 TLS 必须验证证书，allowInsecure 只接受 false；ALPN 仅为 http/1.1 时，fingerprint 必须为 unsafe（标准 Go TLS，仍验证证书）；指纹留空使用 Chrome。"
          >
            <textarea
              className="json-editor"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              rows={15}
              spellCheck={false}
              autoComplete="off"
              maxLength={16384}
            />
          </Field>
          {error && <Alert>{error}</Alert>}
          <div className="row-wrap">
            <Button
              variant="ghost"
              onClick={() => {
                setError("");
                setDraft(
                  JSON.stringify(
                    {
                      xPaddingBytes: "100-1000",
                      scMaxEachPostBytes: 1000000,
                      scMinPostsIntervalMs: "30-60",
                      xmux: { maxConcurrency: "8-16" },
                    },
                    null,
                    2,
                  ),
                );
              }}
            >
              填入基础示例
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setError("");
                setDraft(
                  JSON.stringify(
                    {
                      downloadSettings: {
                        address: "download.example.com",
                        port: 443,
                        network: "xhttp",
                        security: "tls",
                        tlsSettings: {
                          serverName: "download.example.com",
                          allowInsecure: false,
                          alpn: ["h2"],
                          fingerprint: "chrome",
                        },
                        xhttpSettings: { path: "/download", host: "" },
                      },
                    },
                    null,
                    2,
                  ),
                );
              }}
            >
              填入独立下载示例
            </Button>
            <Button variant="secondary" onClick={apply}>
              应用 XHTTP 高级选项
            </Button>
            <Button variant="ghost" onClick={finish}>
              取消 XHTTP 编辑
            </Button>
          </div>
        </>
      ) : (
        <p className="tiny muted">
          {fields.length
            ? `已配置：${fields.join("、")}`
            : "使用节点默认高级参数。"}
        </p>
      )}
    </fieldset>
  );
}
