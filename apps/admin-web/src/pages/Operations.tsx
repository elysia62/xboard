import "./Settings.css";
import { SettingsSaveStatus, useSettingsAutosave } from "./SettingsAutosave";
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
  Input,
  Field,
  Icon,
  type IconName,
  date,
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
}: {
  path: string;
  navigate: (to: string) => void;
  config: AdminConfig;
}) {
  const general = settingsMenu.slice(0, 4).some((item) => item.path === path);
  const [policy, setPolicy] = useState<ResetPolicy>(
      config.reset_traffic_method ?? "first_day_month",
    ),
    [restrictDomains, setRestrictDomains] = useState(
      !!config.email_whitelist_enable,
    ),
    [pathDraft, setPathDraft] = useState(config.site.subscribe_path);
  const save = useSettingsAutosave();
  const edit = (event: FormEvent<HTMLFormElement>) => {
    const target = event.target;
    if (!(
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement
    ))
      return;
    const form = event.currentTarget;
    const name = target.name;
    const checkbox =
      target instanceof HTMLInputElement && target.type === "checkbox";
    let patch: Partial<AdminConfig>;
    let key = name;
    if (
      name === "email_whitelist_enable" ||
      name === "email_whitelist_suffix"
    ) {
      const data = new FormData(form);
      key = "email_whitelist_enable";
      const enabled = data.has(key);
      const suffix = String(data.get("email_whitelist_suffix") ?? "")
        .split(/[\s,，;；]+/)
        .filter(Boolean);
      patch = {
        email_whitelist_enable: enabled,
        email_whitelist_suffix: suffix,
      };
      if (enabled && !suffix.length) {
        save.change(key, null, "请输入允许注册的邮箱后缀");
        return;
      }
    } else if (!target.validity.valid) {
      save.change(key, null, target.validationMessage);
      return;
    } else if (name === "subscribe_path") {
      patch = { site: { subscribe_path: target.value.trim() } };
    } else if (name === "stop_register" && checkbox) {
      patch = { registration_open: !target.checked };
    } else if (checkbox) {
      patch = { [name]: target.checked };
    } else {
      patch = {
        [name]:
          target.type === "number" ? Number(target.value) : target.value.trim(),
      };
    }
    save.change(key, async () => {
      await api.post(ADMIN + "/config/save", patch);
    });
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
        onChange={edit}
        onSubmit={(event) => {
          event.preventDefault();
          void save.flush();
        }}
      >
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
                  name="email_whitelist_enable"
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
          <Panel
            title="订阅设置"
            description="管理用户订阅相关配置，包括订阅链接格式、更新频率、流量统计等设置。"
          >
            <div className="stack">
              <Field
                label="月流量重置方式"
                hint="全局流量重置方式，默认每月1号。可以在订阅管理为订阅单独设置。"
              >
                <select
                  name="reset_traffic_method"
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
              <Field
                label="订阅路径"
                hint={`当前订阅路径格式：/${pathDraft}/xxxxxxxxxx。修改后需要重新导入订阅。`}
              >
                <Input
                  name="subscribe_path"
                  required
                  minLength={1}
                  maxLength={32}
                  pattern={"[a-z][a-z0-9_\\-]{0,31}"}
                  value={pathDraft}
                  onChange={(event) => setPathDraft(event.target.value)}
                />
              </Field>
              <div className="settings-toggle">
                <div>
                  <label htmlFor="subscription-info">
                    在订阅中展示订阅信息
                  </label>
                  <small id="subscription-info-hint">
                    开启后将会在用户订阅节点时输出订阅信息。
                  </small>
                </div>
                <StatusSwitch
                  id="subscription-info"
                  name="show_info_to_server_enable"
                  aria-describedby="subscription-info-hint"
                  defaultChecked={config.show_info_to_server_enable}
                />
              </div>
              <div className="settings-toggle">
                <div>
                  <label htmlFor="subscription-protocol">
                    在订阅中线路名称中显示协议名称
                  </label>
                  <small id="subscription-protocol-hint">
                    开启后订阅线路会附带协议名称（例如: [Hy2]香港）
                  </small>
                </div>
                <StatusSwitch
                  id="subscription-protocol"
                  name="show_protocol_to_server_enable"
                  aria-describedby="subscription-protocol-hint"
                  defaultChecked={config.show_protocol_to_server_enable}
                />
              </div>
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
                hint="节点从面板获取数据的间隔频率。"
              >
                <Input
                  name="server_pull_interval"
                  placeholder="请输入拉取间隔"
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
                hint="节点推送数据到面板的间隔频率。"
              >
                <Input
                  name="server_push_interval"
                  placeholder="请输入推送间隔"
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
        <SettingsSaveStatus state={save} />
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
  return (
    <>
      <PageHeader
        title="系统设置"
        description="管理系统核心配置，包括站点、安全、订阅、节点和通知等设置。"
      />
      <QueryState
        loading={query.loading}
        error={query.error}
        retry={query.reload}
      >
        {query.data && (
          <SettingsForm path={path} navigate={navigate} config={query.data} />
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
