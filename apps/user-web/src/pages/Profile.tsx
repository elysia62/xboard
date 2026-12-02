import "./UserPages.css";
import { useState, type FormEvent } from "react";
import { api, USER, type UserProfile } from "@xboard/api-client";
import {
  Panel,
  Button,
  Field,
  Input,
  Alert,
  Modal,
  messageOf,
} from "@xboard/ui";

import { TelegramCards } from "./TelegramCards";

type SignedOut = (message: string) => void;
export function Profile({
  user,
  onSignedOut,
  onChange,
}: {
  user: UserProfile;
  onSignedOut: SignedOut;
  onChange: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [resetSubscription, setResetSubscription] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState("");
  const [resetDone, setResetDone] = useState(false);
  const resetSecurity = async () => {
    setResetBusy(true);
    setResetError("");
    try {
      await api.post(USER + "/resetSecurity");
      await onChange();
      setResetSubscription(false);
      setResetDone(true);
    } catch (cause) {
      setResetError(messageOf(cause));
    } finally {
      setResetBusy(false);
    }
  };
  const changePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const password = String(form.get("new_password"));
      if (password !== form.get("confirm"))
        throw new Error("两次新密码输入不同");
      if (new TextEncoder().encode(password).length > 128)
        throw new Error(
          "新密码的 UTF-8 编码不能超过 128 字节，请缩短密码后重试。",
        );
      await api.post(USER + "/changePassword", {
        old_password: String(form.get("old_password")),
        new_password: password,
      });
      onSignedOut("密码已更新，所有登录会话已撤销。请使用新密码重新登录。");
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="user-page user-profile">
      <div className="user-page-stack">
        <Panel title="修改密码">
          <form
            className="stack user-profile-form"
            onSubmit={(e) => {
              void changePassword(e);
            }}
          >
            {error && <Alert>{error}</Alert>}
            <Field label="旧密码">
              <Input
                placeholder="请输入旧密码"
                name="old_password"
                type="password"
                autoComplete="current-password"
                required
                maxLength={128}
                disabled={busy}
              />
            </Field>
            <Field label="新密码">
              <Input
                placeholder="请输入新密码"
                name="new_password"
                type="password"
                autoComplete="new-password"
                required
                minLength={12}
                maxLength={128}
                disabled={busy}
              />
            </Field>
            <Field label="新密码">
              <Input
                placeholder="请输入新密码"
                aria-label="确认新密码"
                name="confirm"
                type="password"
                autoComplete="new-password"
                required
                minLength={12}
                maxLength={128}
                disabled={busy}
              />
            </Field>
            <Button loading={busy} type="submit">
              保存
            </Button>
          </form>
        </Panel>
        <TelegramCards user={user} refresh={onChange} />
        <Panel title="重置订阅信息" className="user-reset-panel">
          <p className="user-reset-notice">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M12 2 1 21h22L12 2zm-1 6h2v7h-2V8zm0 9h2v2h-2v-2z"
              />
            </svg>
            当你的订阅地址或账户发生泄漏被他人滥用时，可以在此重置订阅信息。避免带来不必要的损失。
          </p>
          {resetDone && <Alert kind="success">重置成功</Alert>}
          <Button
            variant="danger"
            className="user-reset-button"
            onClick={() => {
              setResetError("");
              setResetSubscription(true);
            }}
          >
            重置
          </Button>
        </Panel>
      </div>
      {resetSubscription && (
        <Modal
          title="确定要重置订阅信息？"
          onClose={() => {
            if (!resetBusy) setResetSubscription(false);
          }}
        >
          <p>
            如果您的订阅地址或信息发生泄露可以执行此操作。重置后您的 UUID
            及订阅将会变更，需要重新导入订阅。
          </p>
          {resetError && <Alert>{resetError}</Alert>}
          <div className="modal-actions">
            <Button
              variant="secondary"
              disabled={resetBusy}
              onClick={() => setResetSubscription(false)}
            >
              取消
            </Button>
            <Button
              variant="danger"
              loading={resetBusy}
              onClick={() => void resetSecurity()}
            >
              确认
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
