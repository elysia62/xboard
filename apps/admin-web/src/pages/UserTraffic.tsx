import { useState, type FormEvent } from "react";
import {
  api,
  ADMIN,
  type AdminUser,
  type AdminTrafficResetEvent,
} from "@xboard/api-client";
import {
  useQuery,
  Modal,
  Badge,
  Button,
  Alert,
  Field,
  QueryState,
  Empty,
  Pager,
  bytes,
  dateUtc,
  messageOf,
  resetPolicyNames,
  resetSourceNames,
} from "@xboard/ui";

export function UserTraffic({
  user,
  onClose,
  onSaved,
}: {
  user: AdminUser;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [current, setCurrent] = useState(user),
    [page, setPage] = useState(1);
  const [tab, setTab] = useState("reset"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [success, setSuccess] = useState("");
  const history = useQuery<AdminTrafficResetEvent[]>(
    tab === "history"
      ? ADMIN + "/user/resetLogs?id=" + user.id + "&page=" + page
      : null,
  );
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const eligible =
    !!current.plan_id &&
    !current.banned &&
    (current.expired_at === null || current.expired_at > Date.now() / 1000);
  const reset = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await api.post(ADMIN + "/user/resetTraffic", {
        id: current.id,
        request_id: requestId,
        reason: String(form.get("reason")).trim(),
      });
      try {
        const updated = await api.get<AdminUser>(
          ADMIN + "/user/detail?id=" + current.id,
        );
        setCurrent(updated);
      } catch {
        setError(
          "重置已完成，暂时无法读取最新用量，请关闭弹窗后刷新用户列表。",
        );
      }
      element.reset();
      setPage(1);
      history.reload();
      onSaved();
      setRequestId(crypto.randomUUID());
      setSuccess("流量重置成功");
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="流量重置"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="stack">
        <p className="text-small">
          <strong>{current.email}</strong> · #{current.id}
        </p>
        {error && <Alert>{error}</Alert>}
        {success && <Alert kind="success">{success}</Alert>}
        <div className="user-traffic-tabs" aria-label="流量重置操作">
          <Button
            variant="ghost"
            aria-pressed={tab === "reset"}
            disabled={busy}
            onClick={() => setTab("reset")}
          >
            重置流量
          </Button>
          <Button
            variant="ghost"
            aria-pressed={tab === "history"}
            disabled={busy}
            onClick={() => setTab("history")}
          >
            重置历史
          </Button>
        </div>
        {tab === "reset" ? (
          <>
            <dl className="detail-list">
              <div>
                <dt>当前上传 / 下载</dt>
                <dd>
                  {bytes(current.u)} / {bytes(current.d)}
                </dd>
              </div>
              <div>
                <dt>重置策略</dt>
                <dd>
                  {current.plan_id
                    ? resetPolicyNames[current.reset_traffic_method]
                    : "未订阅"}
                </dd>
              </div>
              <div>
                <dt>下次自动重置（UTC）</dt>
                <dd>{dateUtc(current.next_reset_at)}</dd>
              </div>
            </dl>
            {!eligible && (
              <Alert kind="info">
                仅持有有效套餐且未封禁的账户可以人工重置。
              </Alert>
            )}
            <form
              className="stack traffic-confirm"
              onSubmit={(event) => {
                void reset(event);
              }}
            >
              <Alert kind="info">
                流量重置操作不可逆，请谨慎操作。重置后用户的上传和下载流量将清零。
              </Alert>
              <Field label="重置原因" hint="至少 5 个字符，仅管理员可见。">
                <textarea
                  name="reason"
                  onChange={() => setRequestId(crypto.randomUUID())}
                  required
                  minLength={5}
                  maxLength={500}
                  rows={3}
                  placeholder="请输入重置流量的原因"
                  disabled={busy}
                />
              </Field>
              <label className="check-row">
                <input type="checkbox" required disabled={busy} />
                我已核对账户，确认清空本周期用量
              </label>
              <div className="row-wrap">
                <Button loading={busy} disabled={!eligible} type="submit">
                  确认重置
                </Button>
              </div>
            </form>
          </>
        ) : (
          <>
            <QueryState
              loading={history.loading}
              error={history.error}
              retry={history.reload}
            >
              {history.data?.length ? (
                <div className="table-scroll">
                  <table role="table" className="data-table">
                    <thead role="rowgroup">
                      <tr role="row">
                        <th role="columnheader" scope="col">
                          时间（UTC）
                        </th>
                        <th role="columnheader" scope="col">
                          来源 / 策略
                        </th>
                        <th role="columnheader" scope="col">
                          重置前上传 / 下载
                        </th>
                        <th role="columnheader" scope="col">
                          内部记录
                        </th>
                      </tr>
                    </thead>
                    <tbody role="rowgroup">
                      {history.data.map((event) => (
                        <tr role="row" key={event.id}>
                          <td role="cell">{dateUtc(event.created_at)}</td>
                          <td role="cell">
                            <Badge
                              tone={
                                event.source === "admin" ? "amber" : "neutral"
                              }
                            >
                              {resetSourceNames[event.source]}
                            </Badge>
                            <div className="table-secondary">
                              {resetPolicyNames[event.reset_policy]}
                            </div>
                          </td>
                          <td role="cell">
                            {bytes(event.used_upload)} /{" "}
                            {bytes(event.used_download)}
                          </td>
                          <td role="cell" className="break-word">
                            {event.note || "—"}
                            <div className="table-secondary">
                              {event.actor_id
                                ? `操作人 #${event.actor_id}`
                                : "系统任务"}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty title="暂无重置记录" />
              )}
              <Pager
                page={page}
                count={history.data?.length ?? 0}
                onChange={setPage}
              />
            </QueryState>
          </>
        )}
      </div>
    </Modal>
  );
}
