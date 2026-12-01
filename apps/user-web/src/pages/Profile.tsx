import "./UserPages.css";
import { NotificationPreferences } from "./NotificationPreferences";
import { useEffect, useState, type FormEvent } from "react";
import {
  api,
  USER,
  type UserProfile,
  type Session,
  type EmailStatus,
} from "@xboard/api-client";
import {
  useQuery,
  PageHeader,
  Panel,
  Button,
  Icon,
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

type SignedOut = (message: string) => void;
export function Profile({
  user,
  onSignedOut,
  navigate,
}: {
  user: UserProfile;
  onSignedOut: SignedOut;
  navigate: (to: string) => void;
}) {
  const query = useQuery<Session[]>(USER + "/getActiveSession");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [selected, setSelected] = useState<Session | null>(null),
    [sessionError, setSessionError] = useState("");
  const [removing, setRemoving] = useState(false);
  const [removeOthers, setRemoveOthers] = useState(false);
  const changePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const password = String(form.get("new_password"));
      if (password !== form.get("confirm"))
        throw new Error("两次输入的新密码不一致。");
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
      <PageHeader
        title="个人中心"
        description="管理账户资料、密码与通知偏好。"
      />
      <Panel title="账户信息">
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
          订阅凭据与登录密码分别管理。如需更换订阅链接，请前往「我的订阅」。
        </p>
      </Panel>
      <div className="user-page-stack section-gap">
        <Panel title="修改密码" description="修改成功后，所有登录会话将失效。">
          <form
            className="stack user-profile-form"
            onSubmit={(e) => {
              void changePassword(e);
            }}
          >
            {error && <Alert>{error}</Alert>}
            <Field label="当前密码">
              <Input
                name="old_password"
                type="password"
                autoComplete="current-password"
                required
                maxLength={128}
                disabled={busy}
              />
            </Field>
            <Field label="新密码" hint="至少 12 个字符，最多 128 字节。">
              <Input
                name="new_password"
                type="password"
                autoComplete="new-password"
                required
                minLength={12}
                maxLength={128}
                disabled={busy}
              />
            </Field>
            <Field label="确认新密码">
              <Input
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
              <Icon name="shield" size={16} />
              更新密码
            </Button>
          </form>
        </Panel>
        <NotificationPreferences />
        <EmailVerification onSignedOut={onSignedOut} />
        <Panel
          title="重置订阅信息"
          description="订阅地址或节点连接凭据泄露时，请重置并重新导入客户端。"
        >
          <Button variant="danger" onClick={() => navigate("/subscription")}>
            前往订阅设置
          </Button>
        </Panel>
      </div>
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

function EmailVerification({ onSignedOut }: { onSignedOut: SignedOut }) {
  const query = useQuery<EmailStatus>(USER + "/emailStatus");
  const [code, setCode] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [countdown, setCountdown] = useState(0);
  useEffect(() => {
    if (!countdown) return;
    const timer = setTimeout(
      () => setCountdown((value) => Math.max(0, value - 1)),
      1000,
    );
    return () => clearTimeout(timer);
  }, [countdown]);
  const send = async () => {
    setBusy(true);
    setError("");
    try {
      await api.post("/api/v1/passport/comm/sendEmailVerify", {
        email: query.data?.email,
        purpose: "verify_email",
      });
      setNotice("如果邮箱符合条件，验证码将发送至该邮箱，请检查收件箱。");
      setCountdown(60);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const verify = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.post(USER + "/verifyEmail", { email_code: code });
      onSignedOut("邮箱验证成功，所有登录会话已撤销。请重新登录。");
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel
      title="邮箱验证"
      description="验证邮箱后，可以通过验证码找回账户。"
      className="section-gap"
    >
      <QueryState
        loading={query.loading}
        error={query.error}
        retry={query.reload}
      >
        {query.data?.verified ? (
          <Alert kind="success">{query.data.email} 已验证。</Alert>
        ) : (
          <form
            className="stack user-profile-form"
            onSubmit={(e) => {
              void verify(e);
            }}
          >
            {error && <Alert>{error}</Alert>}
            {notice && <Alert kind="success">{notice}</Alert>}
            <p className="text-small muted">
              验证 {query.data?.email}。验证完成后将撤销所有会话，请重新登录。
            </p>
            {!query.data?.mail_available && (
              <Alert kind="info">站点尚未启用邮件服务，请联系管理员。</Alert>
            )}
            <Field label="邮箱验证码">
              <Input
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                inputMode="numeric"
                autoComplete="one-time-code"
                minLength={12}
                maxLength={12}
                pattern="[0-9]{12}"
                required
                disabled={busy}
              />
            </Field>
            <div className="row-wrap">
              <Button
                variant="secondary"
                disabled={busy || countdown > 0 || !query.data?.mail_available}
                onClick={() => {
                  void send();
                }}
              >
                {countdown ? `${countdown} 秒后可重发` : "发送验证码"}
              </Button>
              <Button
                type="submit"
                loading={busy}
                disabled={!query.data?.mail_available}
              >
                验证邮箱
              </Button>
            </div>
          </form>
        )}
      </QueryState>
    </Panel>
  );
}
