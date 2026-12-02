import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, ADMIN, type AdminUser } from "@xboard/api-client";
import { UserGenerate, submitUserFile } from "./UserGenerate";
import type { UserFilter } from "@xboard/contracts";
import {
  Button,
  Modal,
  Field,
  Input,
  Alert,
  Icon,
  messageOf,
} from "@xboard/ui";
export type OperationalUser = AdminUser & { archived_at: number | null };
type Action = "ban" | "unban" | "archive" | "reset";
export function UserOperations({
  selected,
  search,
  filters,
  onSaved,
  searchControl,
  filterControl,
  columnOptions,
}: {
  selected: OperationalUser[];
  search: string;
  filters: UserFilter[];
  onSaved: () => void;
  searchControl: ReactNode;
  filterControl: ReactNode;
  columnOptions: ReactNode;
}) {
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const [create, setCreate] = useState(false),
    [action, setAction] = useState<Action | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [requestId, setRequestId] = useState(crypto.randomUUID());
  const [feedback, setFeedback] = useState("");
  const scope = selected.length
    ? "selected"
    : search || filters.length
      ? "filtered"
      : "all";
  const scopeLabel = selected.length
    ? `已选 ${selected.length} 人`
    : scope === "filtered"
      ? "筛选结果"
      : "全部用户";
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
      onSaved();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const download = async () => {
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      await submitUserFile("/user/dumpCSV", {
        scope,
        ...(scope === "selected"
          ? { user_ids: selected.map((user) => user.id) }
          : {}),
        ...(scope === "filtered" ? { search, filters } : {}),
      });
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
      <div className="admin-list-toolbar admin-user-toolbar">
        <div className="admin-user-toolbar-main">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setCreate(true);
              setFeedback("");
              setError("");
              setRequestId(crypto.randomUUID());
            }}
          >
            <Icon name="plus" size={16} />
            创建用户
          </Button>
          {searchControl}
        </div>
        <div className="admin-user-toolbar-actions">
          {filterControl}
          <div className="admin-user-operations-control">
            <Button variant="secondary" popoverTarget={menuId}>
              操作
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                aria-hidden="true"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </Button>
            <div
              id={menuId}
              ref={menu}
              popover="auto"
              className="admin-user-operations-menu"
              onClick={(event) => {
                if (
                  (event.target as HTMLElement).closest("button:not(:disabled)")
                )
                  menu.current?.hidePopover();
              }}
            >
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => void download()}
              >
                导出 CSV <small>{scopeLabel}</small>
              </Button>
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
              {columnOptions}
            </div>
          </div>
        </div>
      </div>
      {error && !create && !action && <Alert>{error}</Alert>}
      {feedback && <Alert kind="success">{feedback}</Alert>}
      {create && (
        <UserGenerate
          onClose={() => setCreate(false)}
          onSaved={(message) => {
            setCreate(false);
            setFeedback(message);
            onSaved();
          }}
        />
      )}
      {action && (
        <Modal
          title={labels[action]}
          onClose={() => {
            if (!busy) {
              setAction(null);
            }
          }}
        >
          <form
            className="stack"
            onSubmit={(event) => void submit(event)}
            onChange={() => setRequestId(crypto.randomUUID())}
          >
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
              确认操作
            </Button>
          </form>
        </Modal>
      )}
    </>
  );
}
