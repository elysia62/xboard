import { useEffect, useState } from "react";
import { api, USER } from "@xboard/api-client";
import type { NotificationPreferences as Preferences } from "@xboard/contracts";
import {
  Panel,
  QueryState,
  Button,
  Alert,
  useQuery,
  messageOf,
} from "@xboard/ui";
export function NotificationPreferences() {
  const query = useQuery<Preferences>(USER + "/notification/preferences"),
    [value, setValue] = useState<Preferences | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(false);
  useEffect(() => {
    if (query.data) setValue(query.data);
  }, [query.data]);
  const save = async () => {
    if (!value) return;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      await api.post(USER + "/notification/preferences", {
        revision: value.revision,
        remind_expire: value.remind_expire,
        remind_traffic: value.remind_traffic,
        announcements: value.announcements,
      });
      setSaved(true);
      query.reload();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel
      title="通知"
      description="到期前 24 小时和流量达到 80% 可发送邮件。每次权益或流量周期只提醒一次。"
      className="section-gap"
    >
      <QueryState
        loading={query.loading}
        error={query.error}
        retry={query.reload}
      >
        {value && (
          <div className="stack user-notification-options">
            {!value.email_verified && (
              <Alert kind="info">请先验证账户邮箱，验证后才会接收通知。</Alert>
            )}
            {!value.mail_available && (
              <Alert kind="info">站点暂未配置邮件服务，偏好仍可保存。</Alert>
            )}
            {(
              [
                ["remind_expire", "套餐到期提醒"],
                ["remind_traffic", "流量用量提醒"],
                ["announcements", "接收管理员群发公告"],
              ] as const
            ).map(([key, label]) => (
              <label className="user-notification-row" key={key}>
                <span>{label}</span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={value[key]}
                  disabled={busy || query.loading}
                  onChange={(event) => {
                    setSaved(false);
                    setValue({ ...value, [key]: event.target.checked });
                  }}
                />
              </label>
            ))}
            <p className="muted tiny">
              取消接收会撤销尚未发送的对应邮件，已提交给邮件服务的邮件无法撤回。群发公告默认关闭。
            </p>
            {error && <Alert>{error}</Alert>}
            {saved && <Alert kind="success">通知偏好已保存。</Alert>}
            <Button
              loading={busy}
              disabled={query.loading}
              onClick={() => void save()}
            >
              保存通知偏好
            </Button>
          </div>
        )}
      </QueryState>
    </Panel>
  );
}
