import "./ResponsiveTable.css";
import "./Settings.css";
import { DEFAULT_NODE_INTERVAL_SECONDS } from "@xboard/contracts";
import { TrafficRanking } from "./TrafficRanking";
import { useState, type FormEvent } from "react";
import {
  api,
  ADMIN,
  type AdminConfig,
  type AuditLog,
  type ResetPolicy,
} from "@xboard/api-client";
import {
  useQuery,
  PageHeader,
  Panel,
  Button,
  QueryState,
  Empty,
  Pager,
  Modal,
  Alert,
  Input,
  Field,
  Icon,
  type IconName,
  date,
  messageOf,
  resetPolicyNames,
  resetPolicyDescriptions,
} from "@xboard/ui";

export function TrafficPage() {
  return <TrafficRanking />;
}
export { NoticesPage } from "./NoticesPage";

function SettingsForm({
  config,
  onSaved,
}: {
  config: AdminConfig;
  onSaved: () => void;
}) {
  const sections = [
    { id: "site", title: "站点设置", icon: "globe" },
    { id: "security", title: "安全设置", icon: "shield" },
    { id: "subscription", title: "订阅设置", icon: "layers" },
    { id: "server", title: "节点设置", icon: "globe" },
  ] as const satisfies readonly { id: string; title: string; icon: IconName }[];
  const [section, setSection] = useState<string>("site");
  const [policy, setPolicy] = useState<ResetPolicy>(
      config.reset_traffic_method ?? "monthly",
    ),
    [restrictDomains, setRestrictDomains] = useState(
      !!config.email_whitelist_enable,
    ),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const invalid = Array.from(event.currentTarget.elements).find(
      (
        element,
      ): element is
        HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement =>
        (element instanceof HTMLInputElement ||
          element instanceof HTMLSelectElement ||
          element instanceof HTMLTextAreaElement) &&
        element.willValidate &&
        !element.validity.valid,
    );
    if (invalid) {
      const panel = invalid.closest<HTMLElement>("[data-settings-section]");
      setSection(panel?.dataset.settingsSection ?? "site");
      requestAnimationFrame(() => {
        invalid.focus();
        invalid.reportValidity();
      });
      return;
    }
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await api.post(ADMIN + "/config/save", {
        site_name: String(form.get("site_name")).trim(),
        site: {
          app_url: String(form.get("app_url") ?? "").trim(),
          api_url: String(form.get("api_url") ?? "").trim(),
          allowed_origins: String(form.get("allowed_origins") ?? "")
            .split(/[\s,，]+/)
            .filter(Boolean),
          subscribe_path: String(form.get("subscribe_path") ?? "").trim(),
        },
        registration_open: form.get("registration_open") === "on",
        email_verify_required: form.get("email_verify_required") === "on",
        reset_traffic_method: policy,
        server_push_interval: Number(form.get("server_push_interval")),
        server_pull_interval: Number(form.get("server_pull_interval")),
        email_whitelist_enable: restrictDomains,
        email_whitelist_suffix: String(form.get("email_whitelist_suffix") ?? "")
          .split(/[\s,，;；]+/)
          .map((value) => value.trim())
          .filter(Boolean),
      });
      onSaved();
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="admin-settings-layout">
      <nav className="admin-settings-nav" aria-label="系统设置分类">
        {sections.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={section === item.id}
            aria-controls={`settings-${item.id}`}
            onClick={() => setSection(item.id)}
          >
            <Icon name={item.icon} size={18} />
            {item.title}
          </button>
        ))}
      </nav>
      <form
        className="admin-settings-form"
        onSubmit={(event) => {
          void save(event);
        }}
        noValidate
      >
        {error && <Alert>{error}</Alert>}
        <section
          id="settings-site"
          data-settings-section="site"
          hidden={section !== "site"}
        >
          <Panel
            title="站点设置"
            description="配置站点名称、访问地址和跨域来源。"
          >
            <div className="stack">
              <Field label="站点名称">
                <Input
                  name="site_name"
                  defaultValue={config.site_name}
                  required
                  minLength={1}
                  maxLength={100}
                />
              </Field>
              <Field
                label="站点地址"
                hint="留空使用当前访问域名。填写时使用完整 HTTPS 域名，不含路径。"
              >
                <Input
                  type="url"
                  name="app_url"
                  maxLength={2048}
                  defaultValue={config.site.app_url}
                  placeholder="https://panel.example.com"
                />
              </Field>
              <Field
                label="API 与订阅地址"
                hint="留空使用当前访问域名。填写的域名需要绑定到本项目。"
              >
                <Input
                  type="url"
                  name="api_url"
                  maxLength={2048}
                  defaultValue={config.site.api_url}
                  placeholder="https://panel.example.com"
                />
              </Field>
              <Field
                label="额外跨域来源"
                hint="通常留空。需要从其他站点调用 API 时，每行填写一个受信任的 HTTPS 域名；当前访问域名和上方站点地址自动允许。"
              >
                <textarea
                  name="allowed_origins"
                  rows={3}
                  defaultValue={config.site.allowed_origins.join("\n")}
                />
              </Field>
            </div>
          </Panel>
        </section>
        <section
          id="settings-security"
          data-settings-section="security"
          hidden={section !== "security"}
        >
          <Panel title="安全设置" description="配置用户注册与邮箱验证规则。">
            <div className="stack">
              <label className="checkbox">
                <input
                  name="registration_open"
                  type="checkbox"
                  defaultChecked={config.registration_open}
                />
                开放新用户注册
              </label>
              <label className="checkbox">
                <input
                  name="email_verify_required"
                  type="checkbox"
                  defaultChecked={config.email_verify_required}
                />
                注册必须验证邮箱
              </label>
              {!config.mail_available && (
                <Alert kind="info">
                  尚未配置邮件服务，启用邮箱验证后用户将无法完成注册。
                </Alert>
              )}
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={restrictDomains}
                  onChange={(event) => setRestrictDomains(event.target.checked)}
                />
                限制注册邮箱域名
              </label>
              <Field
                label="允许注册的邮箱域名"
                hint="每行一个完整域名，例如 gmail.com。不含 @、通配符或网址；忽略大小写，不自动包含子域名。关闭限制后保留名单。"
              >
                <textarea
                  name="email_whitelist_suffix"
                  rows={4}
                  defaultValue={config.email_whitelist_suffix?.join("\n") ?? ""}
                  required={restrictDomains}
                  placeholder={"gmail.com\noutlook.com"}
                />
              </Field>
            </div>
          </Panel>
        </section>
        <section
          id="settings-subscription"
          data-settings-section="subscription"
          hidden={section !== "subscription"}
        >
          <Panel
            title="订阅设置"
            description="配置订阅地址和默认流量重置策略。"
          >
            <div className="stack">
              <Field
                label="订阅路径"
                hint="默认 s，即 /s/订阅令牌。修改后立即生效，原短订阅地址失效，用户需要重新导入订阅。"
              >
                <Input
                  name="subscribe_path"
                  required
                  minLength={1}
                  maxLength={32}
                  pattern={"[a-z][a-z0-9_\\-]{0,31}"}
                  defaultValue={config.site.subscribe_path}
                />
              </Field>
              <Field
                label="默认流量重置策略"
                hint={resetPolicyDescriptions[policy]}
              >
                <select
                  value={policy}
                  onChange={(event) =>
                    setPolicy(event.target.value as ResetPolicy)
                  }
                >
                  {Object.entries(resetPolicyNames).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
              <p className="tiny muted">
                采用「跟随系统默认」的套餐在手动载入套餐默认值时使用此策略。续费码保留用户已有策略；不限时套餐不自动重置。日期统一使用
                UTC。
              </p>
            </div>
          </Panel>
        </section>
        <section
          id="settings-server"
          data-settings-section="server"
          hidden={section !== "server"}
        >
          <Panel title="节点设置" description="配置节点上报与拉取间隔。">
            <div className="stack">
              <Field
                label="节点上报间隔（秒）"
                hint="30–120 秒，默认 120 秒。较长间隔减少上报次数，也会延迟流量与设备状态更新；在线记录有效期为 180 秒。"
              >
                <Input
                  name="server_push_interval"
                  type="number"
                  min={30}
                  max={120}
                  step={1}
                  required
                  defaultValue={
                    config.server_push_interval ?? DEFAULT_NODE_INTERVAL_SECONDS
                  }
                />
              </Field>
              <Field
                label="节点拉取间隔（秒）"
                hint="30–3600 秒，默认 120 秒。增大后节点获知封禁、限速及权限变更的延迟也会增加，建议保持 60–120 秒。"
              >
                <Input
                  name="server_pull_interval"
                  type="number"
                  min={30}
                  max={3600}
                  step={1}
                  required
                  defaultValue={
                    config.server_pull_interval ?? DEFAULT_NODE_INTERVAL_SECONDS
                  }
                />
              </Field>
              <p className="tiny muted">
                节点在下一次拉取配置后收到新间隔，实际执行取决于节点端支持；WebSocket
                的同步周期独立。增加间隔不能消除免费版 CPU 限制。
              </p>
            </div>
          </Panel>
        </section>
        <div className="admin-settings-actions">
          <Button type="submit" loading={busy}>
            保存设置
          </Button>
        </div>
      </form>
    </div>
  );
}

export function SettingsPage() {
  const query = useQuery<AdminConfig>(ADMIN + "/config/fetch");
  const [saved, setSaved] = useState(false);
  return (
    <>
      <PageHeader
        title="系统设置"
        description="管理站点信息、注册规则、流量重置与节点同步间隔。"
      />
      {saved && (
        <div className="section-gap">
          <Alert kind="success">系统设置已保存。</Alert>
        </div>
      )}
      <QueryState
        loading={query.loading}
        error={query.error}
        retry={query.reload}
      >
        {query.data && (
          <SettingsForm
            config={query.data}
            onSaved={() => {
              setSaved(true);
              query.reload();
            }}
          />
        )}
      </QueryState>
    </>
  );
}

export function AuditPage() {
  const [page, setPage] = useState(1),
    query = useQuery<AuditLog[]>(ADMIN + "/audit/fetch?page=" + page),
    [selected, setSelected] = useState<AuditLog | null>(null);
  return (
    <>
      <PageHeader
        title="操作审计"
        description="追踪管理员对用户、套餐、节点与系统配置的变更。"
      />
      <Panel>
        <QueryState
          loading={query.loading}
          error={query.error}
          retry={query.reload}
        >
          {query.data?.length ? (
            <>
              <div className="table-scroll">
                <table
                  role="table"
                  className="data-table admin-responsive-table"
                >
                  <thead role="rowgroup">
                    <tr role="row">
                      <th role="columnheader" scope="col">
                        时间
                      </th>
                      <th role="columnheader" scope="col">
                        操作者
                      </th>
                      <th role="columnheader" scope="col">
                        操作
                      </th>
                      <th role="columnheader" scope="col">
                        目标
                      </th>
                      <th role="columnheader" scope="col">
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {query.data.map((a) => (
                      <tr role="row" key={a.id}>
                        <td
                          role="cell"
                          data-label="时间"
                          className="admin-card-primary"
                        >
                          {date(a.created_at, true)}
                        </td>
                        <td role="cell" data-label="操作者">
                          {a.actor_id ? "#" + a.actor_id : "系统"}
                        </td>
                        <td role="cell" data-label="操作">
                          <code>{a.action}</code>
                        </td>
                        <td role="cell" data-label="目标">
                          {a.target}
                        </td>
                        <td
                          role="cell"
                          data-label="操作"
                          className="admin-card-actions"
                        >
                          <Button
                            variant="ghost"
                            onClick={() => setSelected(a)}
                          >
                            详情
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <Empty
              title="暂无操作记录"
              description="管理员执行操作后，相应记录会显示在这里。"
            />
          )}
          <Pager
            page={page}
            count={query.data?.length ?? 0}
            onChange={setPage}
          />
        </QueryState>
      </Panel>
      {selected && (
        <Modal title="操作详情" onClose={() => setSelected(null)}>
          <div className="stack">
            <code>{selected.action}</code>
            <p className="muted tiny">
              {date(selected.created_at, true)} · 操作者 #
              {selected.actor_id ?? "系统"}
            </p>
            <pre className="preview">
              {(() => {
                try {
                  return JSON.stringify(JSON.parse(selected.detail), null, 2);
                } catch {
                  return selected.detail;
                }
              })()}
            </pre>
          </div>
        </Modal>
      )}
    </>
  );
}
