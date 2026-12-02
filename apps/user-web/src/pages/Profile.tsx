import "./UserPages.css";
import { useState, type FormEvent } from "react";
import { api, USER, type UserProfile, type Session } from "@xboard/api-client";
import {
  useQuery,
  Panel,
  Button,
  QueryState,
  Empty,
  Field,
  Input,
  Alert,
  Badge,
  Modal,
  date,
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
  const [showSecurity, setShowSecurity] = useState(false);
  const query = useQuery<Session[]>(
    showSecurity ? USER + "/getActiveSession" : null,
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [selected, setSelected] = useState<Session | null>(null),
    [sessionError, setSessionError] = useState("");
  const [removing, setRemoving] = useState(false);
  const [removeOthers, setRemoveOthers] = useState(false);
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
  const remove = async () => {
    if (!selected) return;
    setRemoving(true);
    setSessionError("");
    try {
      await api.post(USER + "/removeActiveSession", { id: selected.id });
      if (selected.current) onSignedOut("当前会话已撤销，请重新登录。");
      else {
        setSelected(null);
        query.reload();
      }
    } catch (e) {
      setSessionError(messageOf(e));
    } finally {
      setRemoving(false);
    }
  };
  const revokeOthers = async () => {
    setRemoving(true);
    setSessionError("");
    try {
      await api.post(USER + "/removeOtherSessions");
      setRemoveOthers(false);
      query.reload();
    } catch (error) {
      setSessionError(messageOf(error));
    } finally {
      setRemoving(false);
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
      <details
        className="user-account-security section-gap"
        onToggle={(event) => setShowSecurity(event.currentTarget.open)}
      >
        <summary>账户与安全</summary>
        <Panel title="账户信息" className="section-gap">
          <dl className="user-summary user-account-details">
            <div>
              <dt>账户邮箱</dt>
              <dd>{user.email}</dd>
            </div>
            <div>
              <dt>用户编号</dt>
              <dd>#{user.id}</dd>
            </div>
            <div>
              <dt>账户类型</dt>
              <dd>{user.is_admin ? "管理员" : "个人账户"}</dd>
            </div>
          </dl>
          <div className="divider" />
          <p className="muted tiny">
            订阅凭据与登录密码分别管理。如需更换订阅链接，请使用上方「重置订阅信息」。
          </p>
        </Panel>
        <Panel
          title="已登录会话"
          description="当前设备有明确标记。撤销其他会话不会退出当前设备。"
          className="section-gap user-session-list"
          action={
            <div className="row-wrap">
              <Button variant="secondary" onClick={query.reload}>
                刷新会话
              </Button>
              <Button
                variant="ghost"
                disabled={!query.data?.some((value) => !value.current)}
                onClick={() => {
                  setRemoveOthers(true);
                  setSessionError("");
                }}
              >
                撤销其他会话
              </Button>
            </div>
          }
        >
          <QueryState
            loading={query.loading}
            error={query.error}
            retry={query.reload}
          >
            {query.data?.length ? (
              query.data.map((session) => (
                <div key={session.id} className="session-item">
                  <div>
                    {session.current && <Badge tone="green">当前会话</Badge>}
                    <p className="session-agent">
                      {session.user_agent || "未提供浏览器信息"}
                    </p>
                    <p className="session-meta">
                      登录于 {date(session.created_at, true)} · 到期于{" "}
                      {date(session.expires_at, true)}
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    disabled={removing}
                    onClick={() => {
                      setSelected(session);
                      setSessionError("");
                    }}
                  >
                    撤销会话
                  </Button>
                </div>
              ))
            ) : (
              <Empty title="暂无登录会话" />
            )}
          </QueryState>
        </Panel>
      </details>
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
      {removeOthers && (
        <Modal
          title="撤销其他登录会话"
          onClose={() => {
            if (!removing) setRemoveOthers(false);
          }}
        >
          <div className="stack">
            <Alert kind="info">
              将撤销此账户在其他设备上的全部登录会话，保留当前设备。其他设备需要重新登录。
            </Alert>
            {sessionError && <Alert>{sessionError}</Alert>}
            <div className="modal-actions">
              <Button
                variant="secondary"
                disabled={removing}
                onClick={() => setRemoveOthers(false)}
              >
                保留会话
              </Button>
              <Button
                variant="danger"
                loading={removing}
                onClick={() => {
                  void revokeOthers();
                }}
              >
                确认撤销其他会话
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {selected && (
        <Modal
          title="撤销登录会话"
          onClose={() => {
            if (!removing) setSelected(null);
          }}
        >
          <div className="stack">
            <p className="session-agent">
              {selected.user_agent || "未提供浏览器信息"}
            </p>
            <Alert kind="info">
              {selected.current
                ? "这是当前正在使用的会话。撤销后会立即返回登录页面。"
                : "撤销后，该设备需要重新输入密码才能访问账户。"}
            </Alert>
            {sessionError && <Alert>{sessionError}</Alert>}
            <div className="modal-actions">
              <Button
                variant="secondary"
                disabled={removing}
                onClick={() => setSelected(null)}
              >
                保留会话
              </Button>
              <Button
                variant="danger"
                loading={removing}
                onClick={() => {
                  void remove();
                }}
              >
                确认撤销
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
