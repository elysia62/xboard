import "./ResponsiveTable.css";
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
  const history = useQuery<AdminTrafficResetEvent[]>(
    ADMIN + "/user/resetLogs?id=" + user.id + "&page=" + page,
  );
  const [confirm, setConfirm] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [success, setSuccess] = useState("");
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const eligible =
    !!current.plan_id &&
    !current.banned &&
    (current.expired_at === null || current.expired_at > Date.now() / 1000);
  const reset = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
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
        const updated = await api.get<AdminUser[]>(
          ADMIN + "/user/fetch?search=" + encodeURIComponent(current.email),
        );
        const found = updated.find((value) => value.id === current.id);
        if (found) setCurrent(found);
      } catch {
        setError(
          "重置已完成，暂时无法读取最新用量，请关闭弹窗后刷新用户列表。",
        );
      }
      setConfirm(false);
      setPage(1);
      history.reload();
      onSaved();
      setRequestId(crypto.randomUUID());
      setSuccess("流量已重置，套餐有效期和下次重置时间保持不变。");
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="用户流量管理"
      wide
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
          <Alert kind="info">仅持有有效套餐且未封禁的账户可以人工重置。</Alert>
        )}
        {!confirm ? (
          <div>
            <Button
              variant="secondary"
              disabled={!eligible}
              onClick={() => {
                setConfirm(true);
                setError("");
                setSuccess("");
                setRequestId(crypto.randomUUID());
              }}
            >
              人工重置流量
            </Button>
            <p className="tiny muted section-gap">
              服务端会在提交时再次核对用户的套餐与账户状态。
            </p>
          </div>
        ) : (
          <form
            className="stack traffic-confirm"
            onSubmit={(event) => {
              void reset(event);
            }}
          >
            <Alert kind="info">
              确认后将清空该用户当前上传和下载用量，释放本周期流量额度。不会延长套餐有效期或移动原定重置日期。
            </Alert>
            <Field
              label="流量重置原因"
              hint="填写至少 5 个字符，仅管理员可见并保留审计记录。"
            >
              <textarea
                name="reason"
                onChange={() => setRequestId(crypto.randomUUID())}
                required
                minLength={5}
                maxLength={500}
                rows={3}
                placeholder="说明补偿或人工处理的原因"
                disabled={busy}
              />
            </Field>
            <label className="check-row">
              <input type="checkbox" required disabled={busy} />
              我已核对账户，确认清空本周期用量
            </label>
            <div className="row-wrap">
              <Button loading={busy} type="submit">
                确认人工重置
              </Button>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setConfirm(false)}
              >
                取消重置
              </Button>
            </div>
          </form>
        )}
        <div className="divider" />
        <div className="row-between">
          <h3>重置历史</h3>
          <Button variant="ghost" onClick={history.reload}>
            刷新历史
          </Button>
        </div>
        <QueryState
          loading={history.loading}
          error={history.error}
          retry={history.reload}
        >
          {history.data?.length ? (
            <div className="table-scroll">
              <table role="table" className="data-table admin-responsive-table">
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
                      <td
                        role="cell"
                        data-label="时间（UTC）"
                        className="admin-card-primary"
                      >
                        {dateUtc(event.created_at)}
                      </td>
                      <td role="cell" data-label="来源 / 策略">
                        <Badge
                          tone={event.source === "admin" ? "amber" : "neutral"}
                        >
                          {resetSourceNames[event.source]}
                        </Badge>
                        <div className="table-secondary">
                          {resetPolicyNames[event.reset_policy]}
                        </div>
                      </td>
                      <td role="cell" data-label="重置前上传 / 下载">
                        {bytes(event.used_upload)} /{" "}
                        {bytes(event.used_download)}
                      </td>
                      <td
                        role="cell"
                        data-label="内部记录"
                        className="break-word"
                      >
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
            <Empty
              title="暂无重置记录"
              description="该用户发生流量重置后，会显示来源、用量和处理记录。"
            />
          )}
          <Pager
            page={page}
            count={history.data?.length ?? 0}
            onChange={setPage}
          />
        </QueryState>
      </div>
    </Modal>
  );
}
