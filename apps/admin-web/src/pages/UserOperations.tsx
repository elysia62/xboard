import "./ResponsiveTable.css";
import { useEffect, useState, type FormEvent } from "react";
import { api, ADMIN, type AdminUser } from "@xboard/api-client";
import type { BatchCreateUsersResult } from "@xboard/contracts";
import { Button, Modal, Field, Input, Alert, messageOf } from "@xboard/ui";
export type OperationalUser = AdminUser & { archived_at: number | null };
type Action = "ban" | "unban" | "archive" | "reset";
export function UserOperations({
  selected,
  search,
  onSaved,
}: {
  selected: OperationalUser[];
  search: string;
  onSaved: () => void;
}) {
  const [create, setCreate] = useState(false),
    [action, setAction] = useState<Action | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [requestId, setRequestId] = useState(crypto.randomUUID()),
    [created, setCreated] = useState<BatchCreateUsersResult | null>(null),
    [exportCursor, setExportCursor] = useState(0),
    [exportMore, setExportMore] = useState(false);
  useEffect(() => {
    setExportCursor(0);
    setExportMore(false);
  }, [search]);
  const open = (value: Action) => {
    setAction(value);
    setError("");
    setRequestId(crypto.randomUUID());
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const note = String(form.get("note"));
      if (create) {
        const emails = String(form.get("emails"))
          .split(/\r?\n/)
          .map((email) => email.trim())
          .filter(Boolean);
        const result = await api.post<BatchCreateUsersResult>(
          ADMIN + "/user/batchCreate",
          { request_id: requestId, emails, note },
        );
        setCreated(result);
        setCreate(false);
      } else {
        const users = selected.map((user) => ({
          id: user.id,
          config_version: user.config_version,
        }));
        if (action === "ban" || action === "unban")
          await api.post(ADMIN + "/user/batchUpdate", {
            request_id: requestId,
            users,
            banned: action === "ban",
            note,
          });
        else
          await api.post(
            ADMIN +
              (action === "archive"
                ? "/user/archive"
                : "/user/resetSubscription"),
            { request_id: requestId, ...users[0], note },
          );
        setAction(null);
      }
      onSaved();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const download = async (next: boolean) => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(
        ADMIN +
          "/user/export?search=" +
          encodeURIComponent(search) +
          "&after_id=" +
          (next ? exportCursor : 0),
        { credentials: "include", signal: AbortSignal.timeout(20000) },
      );
      if (!response.ok) throw new Error("导出失败，请刷新后重试。");
      const nextId = response.headers.get("x-next-user-id");
      setExportCursor(Number(nextId ?? 0));
      setExportMore(!!nextId);
      const url = URL.createObjectURL(await response.blob()),
        link = document.createElement("a");
      link.href = url;
      link.download = "users.csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const eligible =
    selected.length > 0 &&
    selected.every((user) => !user.is_admin && user.archived_at === null);
  const labels = {
    ban: "批量封禁",
    unban: "批量解禁",
    archive: "归档用户",
    reset: "重置订阅",
  };
  return (
    <>
      <div className="row-wrap section-gap">
        <Button
          disabled={busy}
          onClick={() => {
            setCreate(true);
            setError("");
            setRequestId(crypto.randomUUID());
          }}
        >
          批量创建用户
        </Button>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => void download(false)}
        >
          导出 CSV（最多 1000 条）
        </Button>
        {exportMore && (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => void download(true)}
          >
            下载下一批
          </Button>
        )}
        {selected.length > 0 && (
          <>
            <span className="text-small muted">
              已选 {selected.length} 位用户
            </span>
            <Button
              variant="secondary"
              disabled={!eligible || busy}
              onClick={() => open("ban")}
            >
              批量封禁（{selected.length}）
            </Button>
            <Button
              variant="secondary"
              disabled={!eligible || busy}
              onClick={() => open("unban")}
            >
              批量解禁
            </Button>
            <Button
              variant="ghost"
              disabled={!eligible || selected.length !== 1 || busy}
              onClick={() => open("reset")}
            >
              重置订阅
            </Button>
            <Button
              variant="ghost"
              disabled={!eligible || selected.length !== 1 || busy}
              onClick={() => open("archive")}
            >
              归档用户
            </Button>{" "}
          </>
        )}
      </div>
      {error && !create && !action && <Alert>{error}</Alert>}
      {(create || action) && (
        <Modal
          title={create ? "批量创建用户" : labels[action!]}
          onClose={() => {
            if (!busy) {
              setCreate(false);
              setAction(null);
            }
          }}
        >
          <form
            className="stack"
            onSubmit={(event) => void submit(event)}
            onChange={() => setRequestId(crypto.randomUUID())}
          >
            {create ? (
              <>
                <p className="muted text-small">
                  每行一个邮箱，最多 10
                  个。系统生成随机密码，仅本次响应可见；新用户没有套餐，由管理员另行分配。邮箱不会自动标记为已验证。
                </p>
                <Field label="邮箱列表">
                  <textarea
                    name="emails"
                    rows={6}
                    required
                    disabled={busy}
                    maxLength={2600}
                  />
                </Field>
              </>
            ) : (
              <>
                <p>{selected.map((user) => user.email).join("、")}</p>
                <p className="muted text-small">
                  {action === "archive"
                    ? "归档不可恢复：撤销登录会话和订阅、清空当前权益，保留邮箱、流量和审计历史。"
                    : "reset" === action
                      ? "旧订阅链接与节点凭据立即失效，用户需重新导入订阅。"
                      : action === "ban"
                        ? "封禁后撤销登录会话，订阅停止提供。"
                        : "允许所选用户重新登录并使用有效权益。"}
                </p>
              </>
            )}
            <Field label="操作原因（至少 5 字）">
              <Input
                name="note"
                required
                minLength={5}
                maxLength={500}
                disabled={busy}
              />
            </Field>
            {error && <Alert>{error}</Alert>}
            <Button type="submit" loading={busy}>
              {create ? "创建并显示凭据" : "确认操作"}
            </Button>
          </form>
        </Modal>
      )}
      {created && (
        <Modal title="创建结果" onClose={() => setCreated(null)}>
          <div className="stack">
            <Alert kind={created.credentials_available ? "success" : "info"}>
              {created.credentials_available
                ? "请立即保存初始密码。关闭后无法再次查看，丢失时请使用邮箱找回。"
                : "此请求已完成，重放不会重新显示密码；可通过邮箱找回设置新密码。"}
            </Alert>
            <div className="table-scroll">
              <table role="table" className="data-table admin-responsive-table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">
                      邮箱
                    </th>
                    <th role="columnheader" scope="col">
                      初始密码（仅此次）
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {created.users.map((user) => (
                    <tr role="row" key={user.id}>
                      <td
                        role="cell"
                        data-label="邮箱"
                        className="admin-card-primary"
                      >
                        {user.email}
                      </td>
                      <td role="cell" data-label="初始密码（仅此次）">
                        <code>{user.password ?? "已隐藏"}</code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Button onClick={() => setCreated(null)}>已保存，关闭</Button>
          </div>
        </Modal>
      )}
    </>
  );
}
