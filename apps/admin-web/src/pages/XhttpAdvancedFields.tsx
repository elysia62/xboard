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
            使用 Xray extra 字段配置填充、请求头及独立下载。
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
      {editing ? (
        <>
          <Field
            label="XHTTP extra（JSON）"
            hint="独立下载不支持 stream-one。下载 TLS 须验证证书。高级参数将出现在订阅中。"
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
