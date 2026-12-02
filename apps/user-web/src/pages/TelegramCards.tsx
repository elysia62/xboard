import { useState } from "react";
import {
  USER,
  type UserProfile,
  type TelegramUserConfig,
  type SubscribeInfo,
} from "@xboard/api-client";
import { Alert, Button, Modal, Panel, QueryState, useQuery } from "@xboard/ui";

function BindingGuide({ close }: { close: () => void }) {
  const bot = useQuery<{ username: string }>(USER + "/telegram/getBotInfo");
  const subscription = useQuery<SubscribeInfo>(USER + "/getSubscribe");
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");
  const command = "/bind " + (subscription.data?.subscribe_url ?? "");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopyError("");
      setCopied(true);
    } catch {
      setCopyError("请手动复制绑定指令。");
    }
  };
  return (
    <Modal
      title="绑定 Telegram"
      onClose={close}
      className="user-telegram-guide"
    >
      <QueryState
        loading={bot.loading || subscription.loading}
        error={bot.error || subscription.error}
        retry={() => {
          bot.reload();
          subscription.reload();
        }}
      >
        {bot.data && subscription.data && (
          <>
            <h3>第一步</h3>
            <p>
              打开 Telegram 搜索{" "}
              <a href={"https://t.me/" + bot.data.username}>
                @{bot.data.username}
              </a>
            </p>
            <h3>第二步</h3>
            <p>向机器人发送您的</p>
            <button
              type="button"
              className="user-binding-command"
              onClick={() => {
                void copy();
              }}
            >
              <code>{command}</code>
            </button>
            {copied && (
              <span className="tiny" role="status">
                复制成功
              </span>
            )}
            {copyError && <Alert>{copyError}</Alert>}
          </>
        )}
      </QueryState>
      <div className="modal-actions">
        <Button onClick={close}>我知道了</Button>
      </div>
    </Modal>
  );
}

export function TelegramCards({
  user,
  refresh,
}: {
  user: UserProfile;
  refresh: () => Promise<void>;
}) {
  const config = useQuery<TelegramUserConfig>(USER + "/comm/config");
  const [guide, setGuide] = useState(false);
  return (
    <>
      {!!config.data?.is_telegram && (
        <Panel
          className="user-telegram-card"
          title="绑定 Telegram"
          action={
            <Button
              className="user-telegram-join"
              onClick={() => setGuide(true)}
              disabled={!!user.telegram_id}
            >
              {user.telegram_id ? "已绑定" : "立即开始"}
            </Button>
          }
        >
          {null}
        </Panel>
      )}
      {!!config.data?.telegram_discuss_link && (
        <Panel
          className="user-telegram-card"
          title="Telegram 讨论组"
          action={
            <a
              className="button button-primary user-telegram-join"
              href={config.data.telegram_discuss_link}
            >
              立即加入
            </a>
          }
        >
          {null}
        </Panel>
      )}
      {guide && (
        <BindingGuide
          close={() => {
            setGuide(false);
            void refresh();
          }}
        />
      )}
    </>
  );
}
