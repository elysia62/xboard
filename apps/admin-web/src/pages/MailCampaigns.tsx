import "./ResponsiveTable.css";
import { useState, type FormEvent } from "react";
import { api, ADMIN } from "@xboard/api-client";
import type { MailCampaign } from "@xboard/contracts";
import {
  useQuery,
  Panel,
  Button,
  Field,
  Input,
  Modal,
  Alert,
  QueryState,
  Empty,
  Badge,
  Pager,
  date,
  messageOf,
} from "@xboard/ui";
export function MailCampaigns() {
  const [page, setPage] = useState(1),
    query = useQuery<MailCampaign[]>(ADMIN + "/mail/campaigns?page=" + page);
  const [edit, setEdit] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [requestId, setRequestId] = useState(crypto.randomUUID()),
    [audience, setAudience] = useState("all"),
    [cancel, setCancel] = useState<MailCampaign | null>(null);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const ids =
        audience === "selected"
          ? String(form.get("user_ids"))
              .split(/[\s,，]+/)
              .filter(Boolean)
              .map(Number)
          : [];
      await api.post(ADMIN + "/mail/campaign", {
        request_id: requestId,
        subject: String(form.get("subject")),
        content: String(form.get("content")),
        audience,
        user_ids: ids,
      });
      setEdit(false);
      query.reload();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    if (!cancel) return;
    setBusy(true);
    setError("");
    try {
      await api.post(ADMIN + "/mail/cancel", { id: cancel.id });
      setCancel(null);
      query.reload();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel
      title="邮件公告"
      description="仅向已验证邮箱、未封禁且主动接收群发公告的用户排队发送。任务按批展开，完成展开不代表已送达。"
      className="section-gap"
      action={
        <div className="row-wrap">
          <Button variant="secondary" onClick={query.reload}>
            刷新邮件状态
          </Button>
          <Button
            onClick={() => {
              setEdit(true);
              setError("");
              setRequestId(crypto.randomUUID());
            }}
          >
            创建群发邮件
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
          <div className="table-scroll">
            <table role="table" className="data-table admin-responsive-table">
              <thead role="rowgroup">
                <tr role="row">
                  <th role="columnheader" scope="col">
                    主题
                  </th>
                  <th role="columnheader" scope="col">
                    任务
                  </th>
                  <th role="columnheader" scope="col">
                    收件人 / 待发
                  </th>
                  <th role="columnheader" scope="col">
                    已提交 / 失败 / 过期
                  </th>
                  <th role="columnheader" scope="col">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {query.data.map((row) => (
                  <tr role="row" key={row.id}>
                    <td
                      role="cell"
                      data-label="主题"
                      className="admin-card-primary"
                    >
                      {row.subject}
                      <div className="table-secondary">
                        {date(row.created_at, true)}
                      </div>
                    </td>
                    <td role="cell" data-label="任务">
                      <Badge
                        tone={
                          row.state === "cancelled"
                            ? "neutral"
                            : row.state === "completed"
                              ? "green"
                              : "amber"
                        }
                      >
                        {row.state === "cancelled"
                          ? "已取消"
                          : row.state === "completed"
                            ? "展开完成"
                            : "排队展开"}
                      </Badge>
                    </td>
                    <td role="cell" data-label="收件人 / 待发">
                      {row.recipient_count} / {row.pending}
                    </td>
                    <td role="cell" data-label="已提交 / 失败 / 过期">
                      {row.sent} / {row.failed} / {row.expired}
                    </td>
                    <td
                      role="cell"
                      data-label="操作"
                      className="admin-card-actions"
                    >
                      <Button
                        variant="ghost"
                        disabled={row.state === "cancelled"}
                        onClick={() => {
                          setCancel(row);
                          setError("");
                        }}
                      >
                        取消待发
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title="暂无群发邮件" />
        )}
        <Pager page={page} count={query.data?.length ?? 0} onChange={setPage} />
      </QueryState>
      {edit && (
        <Modal
          title="创建群发邮件"
          onClose={() => {
            if (!busy) setEdit(false);
          }}
        >
          <form
            className="stack"
            onSubmit={(event) => void submit(event)}
            onChange={() => setRequestId(crypto.randomUUID())}
          >
            <Alert kind="info">
              邮件会在后续定时任务中提交给已配置的邮件服务。本地开发仅生成预览。请核对范围与正文。
            </Alert>
            <Field label="收件范围">
              <select
                value={audience}
                disabled={busy}
                onChange={(event) => setAudience(event.target.value)}
              >
                <option value="all">所有已订阅公告的用户</option>
                <option value="active">其中拥有有效套餐的用户</option>
                <option value="selected">指定用户编号</option>
              </select>
            </Field>
            {audience === "selected" && (
              <Field label="用户编号（空格或逗号分隔，最多 200 个）">
                <Input name="user_ids" required disabled={busy} />
              </Field>
            )}
            <Field label="邮件主题">
              <Input name="subject" required maxLength={150} disabled={busy} />
            </Field>
            <Field label="纯文本正文">
              <textarea
                name="content"
                rows={8}
                required
                maxLength={8000}
                disabled={busy}
              />
            </Field>
            {error && <Alert>{error}</Alert>}
            <Button type="submit" loading={busy}>
              确认创建发送队列
            </Button>
          </form>
        </Modal>
      )}
      {cancel && (
        <Modal
          title="取消尚未发送的邮件"
          onClose={() => {
            if (!busy) setCancel(null);
          }}
        >
          <div className="stack">
            <p>
              停止“{cancel.subject}
              ”后续展开并撤销尚未发送的邮件。已经提交给邮件服务的邮件无法撤回。
            </p>
            {error && <Alert>{error}</Alert>}
            <Button loading={busy} onClick={() => void stop()}>
              确认取消待发
            </Button>
          </div>
        </Modal>
      )}
    </Panel>
  );
}
