import { useState, type FormEvent } from "react";
import { ADMIN, api, type TelegramConfig } from "@xboard/api-client";
import {
  Alert,
  Button,
  Field,
  Input,
  messageOf,
  Panel,
  QueryState,
  useQuery,
} from "@xboard/ui";

export function TelegramSettings() {
  const config = useQuery<TelegramConfig>(ADMIN + "/config/telegram");
  return (
    <QueryState
      loading={config.loading}
      error={config.error}
      retry={config.reload}
    >
      {config.data && (
        <TelegramForm key={config.data.revision} initial={config.data} />
      )}
    </QueryState>
  );
}
function TelegramForm({ initial }: { initial: TelegramConfig }) {
  const [current, setCurrent] = useState(initial);
  const [token, setToken] = useState("");
  const [base, setBase] = useState(initial.telegram_webhook_url);
  const [discuss, setDiscuss] = useState(initial.telegram_discuss_link);
  const [enabled, setEnabled] = useState(initial.telegram_bot_enable);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const changed =
    token !== "" ||
    base !== current.telegram_webhook_url ||
    discuss !== current.telegram_discuss_link ||
    enabled !== current.telegram_bot_enable;
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const updated = await api.post<TelegramConfig>(
        ADMIN + "/config/telegram",
        {
          revision: current.revision,
          telegram_bot_enable: enabled,
          telegram_discuss_link: discuss.trim(),
          telegram_webhook_url: base.trim(),
          ...(token.trim() ? { telegram_bot_token: token.trim() } : {}),
        },
      );
      setCurrent(updated);
      setBase(updated.telegram_webhook_url);
      setDiscuss(updated.telegram_discuss_link);
      setToken("");
      setNotice("Telegram 设置已保存。");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const register = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api.post(ADMIN + "/config/setTelegramWebhook", {
        revision: current.revision,
      });
      setCurrent(await api.get<TelegramConfig>(ADMIN + "/config/telegram"));
      setNotice("Webhook 设置成功");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="Telegram设置">
      <form
        className="stack"
        onSubmit={(event) => {
          void save(event);
        }}
      >
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        <Field label="机器人令牌" hint="请输入从Botfather获取的令牌。">
          <Input
            value={token}
            type="password"
            autoComplete="new-password"
            aria-label="机器人令牌"
            placeholder={
              current.has_token
                ? "已保存，留空保留"
                : "0000000000:xxxxxxxxx_xxxxxxxxxxxxxxx"
            }
            maxLength={145}
            onChange={(event) => setToken(event.target.value)}
          />
        </Field>
        <Field
          label="Webhook Base URL"
          hint="只填写基础地址。留空时使用当前站点网址。"
        >
          <Input
            type="url"
            placeholder="https://example.com"
            value={base}
            maxLength={2048}
            onChange={(event) => setBase(event.target.value)}
          />
        </Field>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          启用Telegram绑定引导
        </label>
        <Field label="群组链接" hint="填写后在用户个人中心显示。">
          <Input
            type="url"
            value={discuss}
            placeholder="https://t.me/xxxxxx"
            maxLength={2048}
            onChange={(event) => setDiscuss(event.target.value)}
          />
        </Field>
        <div>
          <Button loading={busy} disabled={!changed} type="submit">
            保存设置
          </Button>
        </div>
        <div className="stack">
          <strong>设置Webhook</strong>
          <small>
            {changed
              ? "请先保存设置。"
              : current.webhook_registered
                ? "Webhook 已设置。"
                : "设置后，机器人即可接收命令。"}
          </small>
          <Button
            type="button"
            disabled={busy || changed || !current.has_token}
            variant="secondary"
            onClick={() => {
              void register();
            }}
          >
            一键设置
          </Button>
        </div>
      </form>
    </Panel>
  );
}
