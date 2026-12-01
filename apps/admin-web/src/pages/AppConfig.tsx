import { useState, type FormEvent } from "react";
import { api, ADMIN } from "@xboard/api-client";
import type { AppConfig } from "@xboard/contracts";
import {
  useQuery,
  PageHeader,
  Panel,
  QueryState,
  Field,
  Input,
  Button,
  Alert,
  messageOf,
} from "@xboard/ui";

export function AppConfigPage() {
  const query = useQuery<AppConfig>(ADMIN + "/app/fetch");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(false);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!query.data) return;
    const data = new FormData(event.currentTarget),
      text = (key: string) => String(data.get(key) ?? "");
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      await api.post(ADMIN + "/app/save", {
        revision: query.data.revision,
        app_name: text("app_name"),
        app_description: text("app_description"),
        app_url: text("app_url"),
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
      setSaved(true);
      query.reload();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader
        title="客户端配置"
        eyebrow="CLIENT APPLICATION"
        description="设置自有客户端的站点信息、版本与 HTTPS 下载地址。"
      />
      <Panel>
        <QueryState
          loading={query.loading}
          error={query.error}
          retry={query.reload}
        >
          {null}
        </QueryState>
        {error && <Alert>{error}</Alert>}
        {saved && <p role="status">客户端配置已保存</p>}
        {query.data && (
          <form
            key={query.data.revision}
            onSubmit={(e) => {
              void save(e);
            }}
          >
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
                ["app_url", "官网地址"],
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
            {(
              [
                ["windows", "Windows"],
                ["macos", "macOS"],
                ["android", "Android"],
              ] as const
            ).map(([key, label]) => (
              <fieldset key={key}>
                <legend>{label}</legend>
                <Field label={label + " 版本号"}>
                  <Input
                    name={key + "_version"}
                    maxLength={50}
                    defaultValue={query.data![key].version}
                  />
                </Field>
                <Field label={label + " 下载地址"}>
                  <Input
                    name={key + "_url"}
                    type="url"
                    defaultValue={query.data![key].download_url}
                  />
                </Field>
              </fieldset>
            ))}
            <Button type="submit" disabled={busy}>
              {busy ? "保存中…" : "保存客户端配置"}
            </Button>
          </form>
        )}
      </Panel>
    </>
  );
}
