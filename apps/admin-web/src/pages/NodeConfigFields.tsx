import { useState } from "react";
import { nodeConfigSettings, type NodeConfigSettings } from "@xboard/contracts";
import { Alert, Button, Field, messageOf } from "@xboard/ui";

export function NodeConfigFields({
  value,
  onChange,
  disabled,
  onEditing,
}: {
  value: NodeConfigSettings;
  onChange: (value: NodeConfigSettings) => void;
  disabled: boolean;
  onEditing: (editing: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const finish = () => {
    setEditing(false);
    setDraft("");
    setError("");
    onEditing(false);
  };
  const apply = () => {
    try {
      const parsed = nodeConfigSettings.parse(JSON.parse(draft));
      onChange(parsed);
      finish();
    } catch (error) {
      setError(
        error instanceof SyntaxError
          ? "JSON 格式错误，请检查引号、逗号和括号。"
          : messageOf(error),
      );
    }
  };
  return (
    <fieldset className="protocol-fields stack" disabled={disabled}>
      <legend>节点出站、路由与证书</legend>
      <p className="tiny muted">
        {value.custom_outbounds.length} 个自定义出站 ·{" "}
        {value.custom_routes.length} 条原生路由 · 证书：
        {value.cert_config?.cert_mode ?? "节点本地管理"}
      </p>
      <p className="tiny muted">
        这些配置仅供节点使用。目标内核必须与节点本地配置一致，此处不会远程切换内核。
      </p>
      {!editing ? (
        <Button
          variant="secondary"
          onClick={() => {
            setDraft(JSON.stringify(value, null, 2));
            setEditing(true);
            setError("");
            onEditing(true);
          }}
        >
          编辑节点高级配置
        </Button>
      ) : (
        <>
          <Alert kind="info">
            此编辑器可能包含出站密码、证书私钥或 DNS API
            Token，请仅在可信设备操作。原生出站参数仅做结构检查，保存后仍须在目标节点验证完整配置。证书改回
            null 仅停止面板下发，恢复本地配置需重启节点。
          </Alert>
          <Field
            label="节点配置（JSON）"
            hint="kernel_type 为 singbox 或 xray；custom_outbounds 为出站列表，custom_routes 为该内核的原生规则。cert_config 为 null 或明确模式的对象。每个路由目标须引用已声明出站或 direct/block；规则按列表顺序应用。"
          >
            <textarea
              className="json-editor"
              rows={18}
              value={draft}
              spellCheck={false}
              autoComplete="off"
              maxLength={131072}
              onChange={(event) => {
                setDraft(event.target.value);
                setError("");
              }}
            />
          </Field>
          <div className="row-wrap">
            <Button
              variant="ghost"
              onClick={() =>
                setDraft(
                  JSON.stringify(
                    {
                      kernel_type: "singbox",
                      custom_outbounds: [
                        {
                          tag: "egress",
                          protocol: "socks",
                          settings: {
                            server: "127.0.0.1",
                            server_port: 1080,
                            version: "5",
                          },
                        },
                      ],
                      custom_routes: [
                        { domain_suffix: ["example.com"], outbound: "egress" },
                      ],
                      cert_config: null,
                    },
                    null,
                    2,
                  ),
                )
              }
            >
              填入 Sing-box 出站示例
            </Button>
            <Button
              variant="ghost"
              onClick={() =>
                setDraft(
                  JSON.stringify(
                    {
                      kernel_type: "xray",
                      custom_outbounds: [
                        {
                          tag: "egress",
                          protocol: "socks",
                          settings: {
                            servers: [{ address: "127.0.0.1", port: 1080 }],
                          },
                        },
                      ],
                      custom_routes: [
                        {
                          type: "field",
                          domain: ["domain:example.com"],
                          outboundTag: "egress",
                        },
                      ],
                      cert_config: null,
                    },
                    null,
                    2,
                  ),
                )
              }
            >
              填入 Xray 出站示例
            </Button>
            <Button
              variant="ghost"
              onClick={() =>
                setDraft(
                  JSON.stringify(
                    {
                      ...nodeConfigSettings.parse({}),
                      cert_config: {
                        cert_mode: "file",
                        cert_file: "/etc/xboard-node/cert.pem",
                        key_file: "/etc/xboard-node/key.pem",
                      },
                    },
                    null,
                    2,
                  ),
                )
              }
            >
              填入证书文件示例
            </Button>
          </div>
          <p className="tiny muted">
            证书还支持
            self（domain）、http（domain/email/http_port）、dns（domain/email/dns_provider/dns_env）、content（cert_content/key_content）和
            none。DNS 当前支持 Cloudflare；路径指节点上的文件。PEM
            形状校验不证明证书与私钥配对，节点加载结果才决定是否生效。
          </p>
          {error && <Alert>{error}</Alert>}
          <div className="row-wrap">
            <Button variant="secondary" onClick={apply}>
              应用节点配置
            </Button>
            <Button variant="ghost" onClick={finish}>
              取消配置修改
            </Button>
            <Button
              variant="ghost"
              onClick={() =>
                setDraft(JSON.stringify(nodeConfigSettings.parse({}), null, 2))
              }
            >
              填入空配置
            </Button>
          </div>
        </>
      )}
    </fieldset>
  );
}
