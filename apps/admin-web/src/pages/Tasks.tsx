import "./ResponsiveTable.css";
import { useState } from "react";
import {
  request,
  ApiError,
  ADMIN,
  type ScheduledJobName,
  type ScheduledJobState,
  type JobRunResult,
  type SystemStatus,
} from "@xboard/api-client";
import {
  useQuery,
  PageHeader,
  Panel,
  Button,
  Badge,
  QueryState,
  Empty,
  Alert,
  Modal,
  dateUtc,
  messageOf,
} from "@xboard/ui";

const names: Record<ScheduledJobName, string> = {
  traffic_reset: "到期流量重置",
  cleanup: "过期记录清理",
  mail: "邮件发送",
};
const descriptions: Record<ScheduledJobName, string> = {
  traffic_reset: "重置已到计划时间且符合条件的订阅用量，保留每次重置记录。",
  cleanup:
    "分批清理过期会话、登录尝试、离线设备及超过 30 天的流量明细；保留每日统计和报告去重记录。",
  mail: "向已配置的邮件服务提交待发送邮件；本地开发环境仅保留预览。",
};
const statuses: Record<ScheduledJobState["status"] | "skipped", string> = {
  never: "尚未执行",
  running: "执行中",
  succeeded: "本批次完成",
  partial: "部分完成",
  failed: "执行失败",
  abandoned: "执行中断",
  skipped: "本次已跳过",
};
const backlogNames: Record<string, string> = {
  invalid_reset_schedules: "异常重置计划",
  traffic_resets: "待重置流量",
  expired_sessions: "过期会话",
  expired_login_attempts: "过期登录尝试",
  stale_online_devices: "过期在线记录",
  expired_traffic_events: "超过 30 天的流量明细",
  pending_mail: "待发送邮件",
  failed_mail: "失败邮件",
  pending_notifications: "待生成通知",
  pending_campaigns: "待展开群发任务",
};
const countNames: Record<string, string> = {
  processed: "已处理",
  reset: "已重置",
  scanned: "已检查",
  checked: "已核对",
  deleted: "已删除",
  expired: "已过期",
  succeeded: "成功",
  sent: "已发送",
  failed: "失败",
  skipped: "已跳过",
  pending: "待处理",
  retained: "已保留",
  errors: "异常",
  backlog_before: "执行前积压",
  backlog_after: "剩余积压",
  sessions_deleted: "已清理会话",
  login_attempts_deleted: "已清理登录尝试",
  online_devices_deleted: "已清理在线记录",
  traffic_events_deleted: "已清理流量明细",
  reminders_created: "已创建提醒",
  campaign_recipients: "已展开群发收件人",
  notifications_queued: "已生成通知邮件",
};
const countSummary = (counts: Record<string, number>) =>
  Object.entries(counts)
    .filter(([name]) => !name.startsWith("backlog_capped_"))
    .map(([name, count]) => {
      const capped =
        name === "backlog_before"
          ? counts["backlog_capped_before"]
          : name === "backlog_after"
            ? counts["backlog_capped_after"]
            : 0;
      return `${countNames[name] ?? name} ${count}${capped ? "+" : ""}`;
    })
    .join(" · ") || "无计数记录";

export function TasksPage() {
  const query = useQuery<SystemStatus>(ADMIN + "/system/status");
  const [selected, setSelected] = useState<ScheduledJobState | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [result, setResult] = useState<JobRunResult | null>(null);
  const run = async () => {
    if (!selected) return;
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const response = await request<JobRunResult>(ADMIN + "/system/jobs/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job: selected.job }),
        timeoutMs: 120_000,
      });
      setResult(response);
      setSelected(null);
      query.reload();
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 0
          ? "暂时无法确认本次执行结果。请关闭弹窗并刷新任务状态，核对完成前请勿重复提交。"
          : messageOf(e),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader
        title="后台任务"
        description="查看自动任务最近的执行结果、积压数量与异常。必要时可手动执行一个有限批次。"
        action={
          <Button variant="secondary" onClick={query.reload}>
            刷新任务状态
          </Button>
        }
      />
      {error && !selected && (
        <div className="section-gap">
          <Alert>{error}</Alert>
        </div>
      )}
      {result && (
        <div className="section-gap">
          <Alert
            kind={
              result.status === "failed"
                ? "error"
                : result.status === "succeeded"
                  ? "success"
                  : "info"
            }
          >
            {names[result.job]}：{statuses[result.status]}。
            {result.status === "skipped"
              ? "任务可能正在执行或处于 30 秒冷却期，请稍后刷新状态。"
              : "本次只执行一个批次，请结合积压数量核对后续进展。"}
            {result.error_code && ` 错误分类：${result.error_code}`}
            <div className="tiny">{countSummary(result.counts)}</div>
          </Alert>
        </div>
      )}
      <QueryState
        loading={query.loading}
        error={query.error}
        retry={query.reload}
      >
        <Panel
          title="待处理数量"
          description="数字为当前扫描结果；带 + 表示达到统计上限，实际积压可能更多。"
          className="section-gap"
        >
          <div className="queue-grid">
            {Object.entries(query.data?.backlog ?? {}).map(([key, value]) => (
              <div key={key}>
                <span>{backlogNames[key] ?? key}</span>
                <strong>
                  {value.count}
                  {value.capped ? "+" : ""}
                </strong>
              </div>
            ))}
          </div>
          {!Object.keys(query.data?.backlog ?? {}).length && (
            <Empty title="暂无任务统计" />
          )}
          <p className="tiny muted section-gap">
            服务器时间：{query.data ? dateUtc(query.data.server_time) : "—"}
          </p>
        </Panel>
        <Panel
          className="section-gap"
          title="任务执行记录"
          description="所有时间使用 UTC。批次完成并不代表所有邮件均已发送成功。"
        >
          {query.data?.jobs.length ? (
            <div className="table-scroll">
              <table role="table" className="data-table admin-responsive-table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">
                      任务
                    </th>
                    <th role="columnheader" scope="col">
                      最近状态
                    </th>
                    <th role="columnheader" scope="col">
                      最近时间（UTC）
                    </th>
                    <th role="columnheader" scope="col">
                      处理情况
                    </th>
                    <th role="columnheader" scope="col">
                      操作
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {query.data.jobs.map((job) => (
                    <tr role="row" key={job.job}>
                      <td
                        role="cell"
                        data-label="任务"
                        className="admin-card-primary"
                      >
                        <strong>{names[job.job]}</strong>
                        <div className="table-secondary task-description">
                          {descriptions[job.job]}
                        </div>
                      </td>
                      <td role="cell" data-label="最近状态">
                        <Badge
                          tone={
                            job.running
                              ? "amber"
                              : job.status === "succeeded"
                                ? "green"
                                : job.status === "failed" ||
                                    job.status === "abandoned"
                                  ? "red"
                                  : "neutral"
                          }
                        >
                          {job.running ? "执行中" : statuses[job.status]}
                        </Badge>
                        {job.consecutive_failures > 0 && (
                          <div className="table-secondary danger-text">
                            连续异常 {job.consecutive_failures} 次
                          </div>
                        )}
                        {job.last_error_code && (
                          <div className="table-secondary mono">
                            {job.last_error_code}
                          </div>
                        )}
                      </td>
                      <td role="cell" data-label="最近时间（UTC）">
                        {job.last_started_at
                          ? dateUtc(job.last_started_at)
                          : "尚未执行"}
                        <div className="table-secondary">
                          {job.last_finished_at
                            ? `完成于 ${dateUtc(job.last_finished_at)}`
                            : job.running
                              ? `执行保护至 ${dateUtc(job.lease_until)}`
                              : "—"}
                        </div>
                      </td>
                      <td role="cell" data-label="处理情况">
                        {countSummary(job.counts)}
                        <div className="table-secondary">
                          累计执行 {job.total_runs} 次 · 异常{" "}
                          {job.total_failures} 次
                          {job.duration_ms !== null
                            ? ` · 最近 ${job.duration_ms} ms`
                            : ""}
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="操作"
                        className="admin-card-actions"
                      >
                        <Button
                          variant="secondary"
                          disabled={job.running}
                          onClick={() => {
                            setSelected(job);
                            setError("");
                            setResult(null);
                          }}
                        >
                          执行一批
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty
              title="暂无后台任务"
              description="任务配置后，会在这里显示执行状态。"
            />
          )}
        </Panel>
      </QueryState>
      {selected && (
        <Modal
          title={`手动执行：${names[selected.job]}`}
          onClose={() => {
            if (!busy) setSelected(null);
          }}
        >
          <div className="stack">
            {error && <Alert>{error}</Alert>}
            <p>{descriptions[selected.job]}</p>
            <Alert kind="info">
              本次只处理一个有限批次；相同任务正在运行时会跳过。部分任务可能需要约两分钟，执行后请查看实际状态和待处理数量。
            </Alert>
            <div className="modal-actions">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setSelected(null)}
              >
                取消
              </Button>
              <Button
                loading={busy}
                onClick={() => {
                  void run();
                }}
              >
                确认执行一批
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
