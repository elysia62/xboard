import { useRef, type FormEvent } from "react";
import { api, ADMIN } from "@xboard/api-client";
import { appConfigInput, type AppConfig } from "@xboard/contracts";
import "./AppConfig.css";
import { SettingsSaveStatus, useSettingsAutosave } from "./SettingsAutosave";
import { useQuery, Panel, QueryState, Field, Input } from "@xboard/ui";

export function AppConfigPage() {
  const query = useQuery<AppConfig>(ADMIN + "/app/fetch");
  const save = useSettingsAutosave();
  const revision = useRef<number | null>(null);
  function change(event: FormEvent<HTMLFormElement>) {
    if (!query.data) return;
    const data = new FormData(event.currentTarget),
      text = (key: string) => String(data.get(key) ?? "");
    const value = appConfigInput.safeParse({
      revision: revision.current ?? query.data.revision,
      app_name: text("app_name"),
      app_description: text("app_description"),
      logo: text("logo"),
      tos_url: text("tos_url"),
      privacy_policy_url: text("privacy_policy_url"),
      ...Object.fromEntries(
        ["windows", "macos", "android"].map((p) => [
          p,
          { version: text(p + "_version"), download_url: text(p + "_url") },
        ]),
      ),
    });
    if (!value.success) {
      save.change("app", null, value.error.issues[0]?.message);
      return;
    }
    save.change("app", async () => {
      const result = await api.post<AppConfig>(ADMIN + "/app/save", {
        ...value.data,
        revision: revision.current ?? value.data.revision,
      });
      revision.current = result.revision;
    });
  }
  return (
    <Panel title="APP设置" description="管理客户端配置，包括版本和下载地址。">
      <QueryState
        loading={query.loading}
        error={query.error}
        retry={query.reload}
      >
        {query.data && (
          <form
            key={query.data.revision}
            className="app-config-form"
            onChange={change}
            onSubmit={(e) => {
              e.preventDefault();
              void save.flush();
            }}
          >
            <fieldset className="app-config-section">
              <legend>应用信息</legend>
              <Field label="应用名称">
                <Input
                  name="app_name"
                  required
                  maxLength={100}
                  defaultValue={query.data.app_name}
                />
              </Field>
              <Field label="应用说明">
                <Input
                  name="app_description"
                  maxLength={500}
                  defaultValue={query.data.app_description}
                />
              </Field>
              {(
                [
                  ["logo", "Logo 地址"],
                  ["tos_url", "服务条款地址"],
                  ["privacy_policy_url", "隐私政策地址"],
                ] as const
              ).map(([name, label]) => (
                <Field key={name} label={label}>
                  <Input
                    type="url"
                    name={name}
                    defaultValue={query.data![name]}
                  />
                </Field>
              ))}
            </fieldset>
            {(
              [
                ["windows", "Windows"],
                ["macos", "macOS"],
                ["android", "Android"],
              ] as const
            ).map(([key, label]) => (
              <fieldset key={key} className="app-config-section">
                <legend>{label}</legend>
                <Field label={label + "版本"} hint={label + "客户端当前版本号"}>
                  <Input
                    name={key + "_version"}
                    maxLength={50}
                    defaultValue={query.data![key].version}
                    placeholder="请输入"
                  />
                </Field>
                <Field
                  label={label + "下载地址"}
                  hint={label + "客户端下载链接"}
                >
                  <Input
                    name={key + "_url"}
                    type="url"
                    defaultValue={query.data![key].download_url}
                    placeholder="请输入"
                  />
                </Field>
              </fieldset>
            ))}
            <SettingsSaveStatus state={save} />
          </form>
        )}
      </QueryState>
    </Panel>
  );
}
