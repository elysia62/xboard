import { useState, type FormEvent } from "react";
import { api, ADMIN } from "@xboard/api-client";
import type {
  JsonObject,
  SubscriptionNode,
  SubscriptionOutput,
  SubscriptionTemplate,
  TemplateFormat,
  TemplateSourceSyntax,
} from "@xboard/contracts";
import {
  generateSubscription,
  normalizeSubscriptionTemplate,
} from "@xboard/wasm/browser";
import {
  useQuery,
  PageHeader,
  Panel,
  Button,
  Badge,
  Empty,
  QueryState,
  Pager,
  Modal,
  Alert,
  Field,
  Input,
  date,
  messageOf,
} from "@xboard/ui";

const examples: Record<TemplateFormat, JsonObject> = {
  clash: {
    "proxy-groups": [
      { name: "PROXY", type: "select", proxies: ["$nodes", "DIRECT"] },
    ],
    "rule-providers": {
      local: {
        type: "inline",
        behavior: "domain",
        payload: ["+.example.test"],
      },
    },
    rules: ["RULE-SET,local,DIRECT", "MATCH,PROXY"],
  },
  sing_box: {
    outbounds: [
      { type: "selector", tag: "PROXY", outbounds: ["$nodes", "direct"] },
      { type: "direct", tag: "direct" },
    ],
    route: {
      rule_set: [
        {
          type: "inline",
          tag: "local",
          rules: [{ domain_suffix: ["example.test"] }],
        },
      ],
      rules: [{ rule_set: ["local"], action: "route", outbound: "direct" }],
      final: "PROXY",
    },
  },
};
const sampleNodes: SubscriptionNode[] = [
  {
    id: 1,
    name: "Hong Kong 示例",
    tags: ["premium"],
    protocol: "vmess",
    host: "192.0.2.1",
    port: 443,
    tls: {
      enabled: true,
      server_name: "example.test",
      insecure: false,
      alpn: [],
      fingerprint: "",
      reality_public_key: "",
      reality_short_id: "",
      ech: { enabled: false, config: "", query_server_name: "" },
    },
    transport: {
      kind: "tcp",
      path: "",
      host: "",
      service_name: "",
      max_early_data: 0,
      early_data_header_name: "",
      mode: "auto",
      extra: {},
    },
    cipher: "aes-128-gcm",
    flow: "",
  },
  {
    id: 2,
    name: "Tokyo 示例",
    tags: ["standard"],
    protocol: "trojan",
    host: "192.0.2.2",
    port: 443,
    tls: {
      enabled: true,
      server_name: "example.test",
      insecure: false,
      alpn: [],
      fingerprint: "",
      reality_public_key: "",
      reality_short_id: "",
      ech: { enabled: false, config: "", query_server_name: "" },
    },
    transport: {
      kind: "tcp",
      path: "",
      host: "",
      service_name: "",
      max_early_data: 0,
      early_data_header_name: "",
      mode: "auto",
      extra: {},
    },
    cipher: "aes-128-gcm",
    flow: "",
  },
];
export function SubscriptionTemplatesPage() {
  const [page, setPage] = useState(1),
    query = useQuery<SubscriptionTemplate[]>(
      ADMIN + "/subscribe/template/fetch?page=" + page,
    );
  const [edit, setEdit] = useState<SubscriptionTemplate | null | undefined>(),
    [action, setAction] = useState<{
      row: SubscriptionTemplate;
      kind: "activate" | "drop";
    } | null>(null),
    [name, setName] = useState(""),
    [format, setFormat] = useState<TemplateFormat>("clash"),
    [content, setContent] = useState(""),
    [syntax, setSyntax] = useState<TemplateSourceSyntax>("json"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [preview, setPreview] = useState<SubscriptionOutput | null>(null);
  const begin = (row: SubscriptionTemplate | null) => {
    setEdit(row);
    setName(row?.name ?? "");
    setFormat(row?.format ?? "clash");
    setSyntax("json");
    setContent(JSON.stringify(row?.content ?? examples.clash, null, 2));
    setError("");
    setNotice("");
    setPreview(null);
  };
  const parsed = () => normalizeSubscriptionTemplate(format, syntax, content);
  const switchSyntax = async (next: TemplateSourceSyntax) => {
    setError("");
    setPreview(null);
    setNotice("");
    if (next === "yaml") {
      setSyntax(next);
      return;
    }
    setBusy(true);
    try {
      const value = await parsed();
      setContent(JSON.stringify(value, null, 2));
      setSyntax(next);
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const loadNetworkExample = () => {
    const value = structuredClone(examples[format]);
    if (format === "clash") {
      value.dns = {
        enable: true,
        listen: "127.0.0.1:1053",
        ipv6: false,
        "enhanced-mode": "fake-ip",
        "fake-ip-range": "198.18.0.1/16",
        "fake-ip-filter": ["*.lan"],
        "default-nameserver": ["1.1.1.1"],
        nameserver: ["https://1.1.1.1/dns-query"],
      };
      value.tun = {
        enable: false,
        stack: "system",
        "auto-route": true,
        "auto-detect-interface": true,
        "dns-hijack": ["any:53"],
        mtu: 1500,
      };
    } else {
      value.dns = {
        servers: [
          { type: "udp", tag: "bootstrap", server: "1.1.1.1" },
          {
            type: "https",
            tag: "secure",
            server: "1.1.1.1",
            path: "/dns-query",
          },
        ],
        final: "secure",
      };
      value.inbounds = [
        {
          type: "tun",
          tag: "tun-in",
          address: ["172.19.0.1/30"],
          auto_route: false,
          dns_mode: "disabled",
          mtu: 1500,
        },
      ];
      value.route = {
        ...(value.route as JsonObject),
        auto_detect_interface: true,
        default_domain_resolver: "bootstrap",
      };
    }
    setSyntax("json");
    setContent(JSON.stringify(value, null, 2));
    setPreview(null);
    setError("");
    setNotice(
      "已载入 DNS / TUN 示例，请按客户端平台调整。Clash 的 TUN 默认关闭；Sing-box 的 TUN 入站会创建虚拟网卡，示例不自动接管路由。",
    );
  };
  const check = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    setPreview(null);
    try {
      const value = await parsed();
      const result = await generateSubscription({
        format,
        credential: "550e8400-e29b-41d4-a716-446655440000",
        nodes: sampleNodes,
        template: value,
      });
      setPreview(result);
      setNotice("校验通过，已使用两条示例线路生成配置。");
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await parsed();
      await api.post(ADMIN + "/subscribe/template/save", {
        ...(edit ? { id: edit.id, revision: edit.revision } : {}),
        name,
        format,
        syntax,
        source: content,
      });
      setEdit(undefined);
      query.reload();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!action) return;
    setBusy(true);
    setError("");
    try {
      const { row, kind } = action;
      await api.post(ADMIN + "/subscribe/template/" + kind, {
        id: row.id,
        revision: row.revision,
        ...(kind === "activate" ? { enabled: !row.enabled } : {}),
      });
      setAction(null);
      query.reload();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader
        eyebrow="ROUTING WITH INTENT"
        title="订阅模板"
        description="按客户端格式配置策略组和分流规则。每种格式可启用一个模板，未启用时使用系统默认配置。"
        action={<Button onClick={() => begin(null)}>创建模板</Button>}
      />
      <Panel>
        <QueryState
          loading={query.loading}
          error={query.error}
          retry={query.reload}
        >
          {query.data?.length ? (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>模板</th>
                    <th>格式</th>
                    <th>状态</th>
                    <th>版本</th>
                    <th>更新于</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {query.data.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <strong>{row.name}</strong>
                      </td>
                      <td>
                        {row.format === "clash" ? "Clash / Mihomo" : "Sing-box"}
                      </td>
                      <td>
                        <Badge tone={row.enabled ? "green" : "neutral"}>
                          {row.enabled ? "已启用" : "草稿"}
                        </Badge>
                      </td>
                      <td>{row.revision}</td>
                      <td>{date(row.updated_at, true)}</td>
                      <td>
                        <div className="table-actions">
                          <Button variant="ghost" onClick={() => begin(row)}>
                            编辑
                          </Button>
                          <Button
                            variant="ghost"
                            onClick={() => {
                              setAction({ row, kind: "activate" });
                              setError("");
                            }}
                          >
                            {row.enabled ? "停用" : "启用"}
                          </Button>
                          <Button
                            variant="ghost"
                            onClick={() => {
                              setAction({ row, kind: "drop" });
                              setError("");
                            }}
                          >
                            删除
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty
              title="正在使用默认模板"
              description="可以先创建草稿并预览，再为对应客户端启用。"
            />
          )}
          <Pager
            page={page}
            count={query.data?.length ?? 0}
            onChange={setPage}
          />
        </QueryState>
      </Panel>
      {edit !== undefined && (
        <Modal
          title={edit ? "编辑订阅模板" : "创建订阅模板"}
          onClose={() => {
            if (!busy) setEdit(undefined);
          }}
        >
          <form
            className="stack"
            onSubmit={(e) => {
              void save(e);
            }}
          >
            <div className="grid-2">
              <Field label="模板名称">
                <Input
                  value={name}
                  disabled={busy}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={80}
                  required
                />
              </Field>
              <Field label="客户端格式">
                <select
                  value={format}
                  disabled={!!edit || busy}
                  onChange={(e) => {
                    const f = e.target.value as TemplateFormat;
                    setFormat(f);
                    setSyntax("json");
                    setContent(JSON.stringify(examples[f], null, 2));
                    setPreview(null);
                    setNotice("");
                  }}
                >
                  <option value="clash">Clash / Mihomo</option>
                  <option value="sing_box">Sing-box</option>
                </select>
              </Field>
            </div>
            {edit?.enabled === 1 && (
              <Alert kind="info">
                此模板已启用。保存后将用于下一次订阅更新。
              </Alert>
            )}
            <p className="text-small muted">
              以 $nodes 插入用户可访问且兼容客户端的线路，保留 PROXY
              组和最终规则。支持 DNS / TUN 配置、Clash select / url-test /
              fallback / load-balance 策略、常用域名/IP/端口规则与 inline /
              HTTPS
              远程规则集；服务器不会下载远程规则。禁止在模板中填写代理节点或用户凭据。
            </p>
            <div className="row-wrap">
              <Field label="输入语法">
                <select
                  value={syntax}
                  disabled={busy || format !== "clash"}
                  onChange={(event) =>
                    void switchSyntax(
                      event.target.value as TemplateSourceSyntax,
                    )
                  }
                >
                  <option value="json">JSON</option>
                  <option value="yaml">YAML（Clash / Mihomo）</option>
                </select>
              </Field>
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={loadNetworkExample}
              >
                载入 DNS / TUN 示例
              </Button>
            </div>
            <p className="tiny muted">
              YAML 禁用标签、锚点、别名、合并键和重复键。保存为规范
              JSON，重新编辑时不保留注释或原始排版。TUN
              需要客户端系统权限；未配置时不会自动开启。
            </p>
            <Field label={syntax === "yaml" ? "模板 YAML" : "模板 JSON"}>
              <textarea
                aria-label={syntax === "yaml" ? "模板 YAML" : "模板 JSON"}
                rows={18}
                value={content}
                disabled={busy}
                onChange={(e) => {
                  setContent(e.target.value);
                  setPreview(null);
                  setNotice("");
                }}
                required
                maxLength={65536}
                spellCheck={false}
              />
            </Field>
            <p className="tiny muted">
              分组可用 xboard-filter 的 include / exclude
              按名称或标签匹配，xboard-fallback
              显式指定空组回退。未指定回退且分组无匹配线路时，订阅将报错；请按实际线路分组测试。
            </p>
            {error && <Alert>{error}</Alert>}
            {notice && <Alert kind="info">{notice}</Alert>}
            <div className="modal-actions">
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  void check();
                }}
              >
                校验并预览
              </Button>
              <Button type="submit" loading={busy}>
                保存模板
              </Button>
            </div>
            {preview && (
              <pre className="preview" aria-label="模板预览">
                {preview.content}
              </pre>
            )}
          </form>
        </Modal>
      )}
      {action && (
        <Modal
          title={
            action.kind === "drop"
              ? "删除订阅模板"
              : action.row.enabled
                ? "停用订阅模板"
                : "启用订阅模板"
          }
          onClose={() => {
            if (!busy) setAction(null);
          }}
        >
          <div className="stack">
            {error && <Alert>{error}</Alert>}
            <p>
              {action.kind === "drop"
                ? `确认删除「${action.row.name}」？若它正在使用，对应格式将恢复系统默认配置。`
                : action.row.enabled
                  ? `停用「${action.row.name}」后，该格式恢复系统默认配置。`
                  : `启用「${action.row.name}」后，它会替换该格式当前模板。用户下次更新订阅时生效。`}
            </p>
            <Button
              variant={action.kind === "drop" ? "danger" : "primary"}
              loading={busy}
              onClick={() => {
                void confirm();
              }}
            >
              确认
              {action.kind === "drop"
                ? "删除"
                : action.row.enabled
                  ? "停用"
                  : "启用"}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
