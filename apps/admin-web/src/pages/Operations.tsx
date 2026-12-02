import "./Settings.css";
import { StatusSwitch } from "./StatusSwitch";
import { AppConfigPage } from "./AppConfig";
import { SubscriptionTemplatesPage } from "./SubscriptionTemplates";
import { TelegramSettings } from "./TelegramSettings";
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
} from "@xboard/ui";

export function TrafficPage() {
  return <TrafficRanking />;
}
export { NoticesPage } from "./NoticesPage";

export const settingsMenu = [
  { path: "/config/system", title: "站点设置", icon: "globe" },
  { path: "/config/system/safe", title: "安全设置", icon: "shield" },
  { path: "/config/system/subscribe", title: "订阅设置", icon: "layers" },
  { path: "/config/system/server", title: "节点配置", icon: "globe" },
  { path: "/config/system/telegram", title: "Telegram设置", icon: "globe" },
  { path: "/config/system/app", title: "APP设置", icon: "settings" },
  {
    path: "/config/system/subscribe-template",
    title: "订阅模板",
    icon: "layers",
  },
] as const satisfies readonly { path: string; title: string; icon: IconName }[];

function SettingsForm({
  path,
  navigate,
  config,
  onSaved,
}: {
  path: string;
  navigate: (to: string) => void;
  config: AdminConfig;
  onSaved: () => void;
}) {
  const general = settingsMenu.slice(0, 4).some((item) => item.path === path);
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
      if (panel?.dataset.settingsSection)
        navigate(panel.dataset.settingsSection);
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
        site_description: String(form.get("site_description") ?? "").trim(),
        logo: String(form.get("logo") ?? "").trim(),
        site: {
          subscribe_path: String(form.get("subscribe_path") ?? "").trim(),
        },
        registration_open: !form.has("stop_register"),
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
      <aside className="admin-settings-sidebar">
        <select
          className="admin-settings-select"
          aria-label="系统设置分类"
          value={path}
          onChange={(event) => navigate(event.target.value)}
        >
          {settingsMenu.map((item) => (
            <option key={item.path} value={item.path}>
              {item.title}
            </option>
          ))}
        </select>
        <nav className="admin-settings-nav" aria-label="系统设置分类">
          {settingsMenu.map((item) => (
            <button
              key={item.path}
              type="button"
              aria-pressed={path === item.path}
              aria-controls={`settings-${item.path.split("/").pop()}`}
              onClick={() => navigate(item.path)}
            >
              <Icon name={item.icon} size={18} />
              {item.title}
            </button>
          ))}
        </nav>
      </aside>
      <form
        className="admin-settings-form"
        hidden={!general}
        onSubmit={(event) => {
          void save(event);
        }}
        noValidate
      >
        {error && <Alert>{error}</Alert>}
        <section
          id="settings-system"
          data-settings-section="/config/system"
          hidden={path !== "/config/system"}
        >
          <Panel
            title="站点设置"
            description="配置站点基本信息，包括站点名称、描述和标识。"
          >
            <div className="stack">
              <Field label="站点名称" hint="用于显示需要站点名称的地方。">
                <Input
                  name="site_name"
                  placeholder="请输入站点名称"
                  defaultValue={config.site_name}
                  required
                  minLength={1}
                  maxLength={100}
                />
              </Field>
              <Field label="站点描述" hint="用于显示需要站点描述的地方。">
                <Input
                  name="site_description"
                  defaultValue={config.site_description}
                  maxLength={500}
                  placeholder="请输入站点描述"
                />
              </Field>
              <Field label="LOGO" hint="用于显示需要LOGO的地方。">
                <Input
                  type="url"
                  name="logo"
                  maxLength={2048}
                  defaultValue={config.logo}
                  placeholder="请输入LOGO URL，末尾不要/"
                />
              </Field>
              <div className="settings-toggle">
                <div>
                  <label htmlFor="stop-registration">停止新用户注册</label>
                  <small id="stop-registration-hint">
                    开启后任何人都将无法进行注册。
                  </small>
                </div>
                <StatusSwitch
                  id="stop-registration"
                  name="stop_register"
                  aria-describedby="stop-registration-hint"
                  defaultChecked={!config.registration_open}
                />
              </div>
            </div>
          </Panel>
        </section>
        <section
          id="settings-safe"
          data-settings-section="/config/system/safe"
          hidden={path !== "/config/system/safe"}
        >
          <Panel title="安全设置">
            <div className="stack">
              <div className="settings-toggle">
                <div>
                  <label htmlFor="restrict-domains">邮箱后缀白名单</label>
                  <small id="restrict-domains-hint">
                    开启后在名单中的邮箱后缀才允许进行注册。
                  </small>
                </div>
                <StatusSwitch
                  id="restrict-domains"
                  aria-describedby="restrict-domains-hint"
                  checked={restrictDomains}
                  onChange={(event) => setRestrictDomains(event.target.checked)}
                />
              </div>
              <div hidden={!restrictDomains}>
                <Field label="邮箱后缀" hint="输入允许的邮箱后缀，每行一个">
                  <textarea
                    name="email_whitelist_suffix"
                    rows={4}
                    defaultValue={
                      config.email_whitelist_suffix?.join("\n") ?? ""
                    }
                    required={restrictDomains}
                    placeholder="输入邮箱后缀，每行一个"
                  />
                </Field>
              </div>
            </div>
          </Panel>
        </section>
        <section
          id="settings-subscribe"
          data-settings-section="/config/system/subscribe"
          hidden={path !== "/config/system/subscribe"}
        >
          <Panel title="订阅设置" description="配置订阅路径和月流量重置方式。">
            <div className="stack">
              <Field
                label="订阅路径"
                hint="修改后原订阅地址会失效，用户需要重新导入订阅。"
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
                label="月流量重置方式"
                hint="全局流量重置方式，可以在订阅管理为订阅单独设置。"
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
            </div>
          </Panel>
        </section>
        <section
          id="settings-server"
          data-settings-section="/config/system/server"
          hidden={path !== "/config/system/server"}
        >
          <Panel title="节点配置">
            <div className="stack">
              <Field
                label="节点拉取动作轮询间隔"
                hint="节点从面板获取数据的间隔频率。30–3600 秒。"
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
              <Field
                label="节点推送动作轮询间隔"
                hint="节点推送数据到面板的间隔频率。30–120 秒。"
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
            </div>
          </Panel>
        </section>
        <div className="admin-settings-actions">
          <Button type="submit" loading={busy}>
            保存设置
          </Button>
        </div>
      </form>
      {path === "/config/system/subscribe-template" && (
        <section
          className="admin-settings-form"
          id="settings-subscribe-template"
        >
          <SubscriptionTemplatesPage />
        </section>
      )}
      {path === "/config/system/app" && (
        <section className="admin-settings-form" id="settings-app">
          <AppConfigPage />
        </section>
      )}
      {path === "/config/system/telegram" && (
        <section className="admin-settings-form" id="settings-telegram">
          <TelegramSettings />
        </section>
      )}
    </div>
  );
}

export function SettingsPage({
  path,
  navigate,
}: {
  path: string;
  navigate: (to: string) => void;
}) {
  const query = useQuery<AdminConfig>(ADMIN + "/config/fetch");
  const [saved, setSaved] = useState(false);
  return (
    <>
      <PageHeader
        title="系统设置"
        description="管理系统核心配置，包括站点、安全、订阅、节点和通知等设置。"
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
            path={path}
            navigate={navigate}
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
                <table role="table" className="data-table">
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
                        <td role="cell">{date(a.created_at, true)}</td>
                        <td role="cell">
                          {a.actor_id ? "#" + a.actor_id : "系统"}
                        </td>
                        <td role="cell">
                          <code>{a.action}</code>
                        </td>
                        <td role="cell">{a.target}</td>
                        <td role="cell">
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
            <Empty title="暂无操作记录" />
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
