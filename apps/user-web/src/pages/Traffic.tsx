import "./UserPages.css";
import { useState } from "react";
import {
  USER,
  type UserTrafficLog,
  type TrafficResetEvent,
  type UserProfile,
} from "@xboard/api-client";
import {
  useQuery,
  Panel,
  Button,
  Badge,
  Empty,
  QueryState,
  Pager,
  bytes,
  dateUtc,
  resetPolicyNames,
  resetPolicyDescriptions,
  resetSourceNames,
} from "@xboard/ui";

export function Traffic({
  user,
  onChange,
}: {
  user: UserProfile;
  onChange: () => Promise<void>;
}) {
  const [page, setPage] = useState(1);
  const history = useQuery<TrafficResetEvent[]>(
    USER + "/traffic/resetLogs?page=" + page,
  );
  const daily = useQuery<UserTrafficLog[]>(USER + "/stat/getTrafficLog");
  const used = user.u + user.d;
  const policy = user.plan_id
    ? resetPolicyNames[user.reset_traffic_method]
    : "未订阅";
  const noAutomaticReset =
    !user.plan_id ||
    user.expired_at === null ||
    user.expired_at <= Date.now() / 1000 ||
    user.reset_traffic_method === "never";
  return (
    <div className="user-page user-traffic">
      <Panel className="user-traffic-panel">
        <p className="user-traffic-notice">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="currentColor"
              d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z"
            />
          </svg>
          流量明细仅保留近一个月数据以供查询。
        </p>
        <QueryState
          loading={daily.loading}
          error={daily.error}
          retry={daily.reload}
        >
          <div className="table-scroll user-traffic-table">
            <table>
              <thead>
                <tr>
                  <th title="按 UTC 日期统计">记录时间</th>
                  <th>实际上行</th>
                  <th>实际下行</th>
                  <th>扣费倍率</th>
                  <th>
                    总计{" "}
                    <span
                      className="user-traffic-help"
                      tabIndex={0}
                      title="公式：(实际上行 + 实际下行) x 扣费倍率 = 扣除流量"
                      aria-label="流量扣费公式"
                    >
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        aria-hidden="true"
                      >
                        <circle cx="12" cy="12" r="9" />
                        <path d="M12 11v6m0-10v1" />
                      </svg>
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {(daily.data ?? []).map((day) => (
                  <tr key={day.record_at + ":" + day.server_rate}>
                    <td>
                      {new Date(day.record_at * 1000)
                        .toISOString()
                        .slice(0, 10)}
                    </td>
                    <td>{trafficBytes(day.raw_u)}</td>
                    <td>{trafficBytes(day.raw_d)}</td>
                    <td>
                      <span className="user-traffic-rate">
                        {day.server_rate} x
                      </span>
                    </td>
                    <td>{trafficBytes(day.u + day.d)}</td>
                  </tr>
                ))}
                {!daily.data?.length && (
                  <tr>
                    <td colSpan={5}>
                      <Empty title="暂无数据" />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </QueryState>
      </Panel>
      <details className="user-traffic-history section-gap">
        <summary>当前周期与重置记录</summary>
        <Panel
          title="当前周期"
          className="section-gap"
          action={
            <Button
              variant="secondary"
              onClick={() => {
                daily.reload();
                history.reload();
                void onChange();
              }}
            >
              刷新流量记录
            </Button>
          }
        >
          <dl className="user-summary">
            <div>
              <dt>本周期上传</dt>
              <dd>{bytes(user.u)}</dd>
            </div>
            <div>
              <dt>本周期下载</dt>
              <dd>{bytes(user.d)}</dd>
            </div>
            <div>
              <dt>剩余流量</dt>
              <dd>{bytes(Math.max(0, user.transfer_enable - used))}</dd>
            </div>
            <div>
              <dt>套餐总量</dt>
              <dd>{bytes(user.transfer_enable)}</dd>
            </div>
          </dl>
        </Panel>
        <Panel
          title="当前重置安排"
          className="section-gap"
          description="管理员分配或续费码生效后，请以最新权益和重置安排为准。"
        >
          <dl className="detail-list">
            <div>
              <dt>生效策略</dt>
              <dd>{policy}</dd>
            </div>
            <div>
              <dt>下次自动重置（UTC）</dt>
              <dd>
                {noAutomaticReset
                  ? "无自动重置计划"
                  : dateUtc(user.next_reset_at)}
              </dd>
            </div>
          </dl>
          <p className="tiny muted section-gap">
            {user.plan_id
              ? user.expired_at === null
                ? "当前为不限时套餐，不进行自动流量重置。"
                : resetPolicyDescriptions[user.reset_traffic_method]
              : "开通套餐后，这里会显示生效的流量重置策略。"}
          </p>
          <p className="tiny muted">
            套餐到期后不自动重置；管理员重置只清空当前用量，不延长有效期或改变下一次重置时间。
          </p>
        </Panel>
        <Panel
          title="重置历史"
          description="每条记录显示重置前的折算上传、下载用量与触发来源。"
          className="section-gap"
        >
          <QueryState
            loading={history.loading}
            error={history.error}
            retry={history.reload}
          >
            {history.data?.length ? (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>重置时间（UTC）</th>
                      <th>来源</th>
                      <th>重置前上传</th>
                      <th>重置前下载</th>
                      <th>当时策略</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.data.map((event) => (
                      <tr key={event.id}>
                        <td>{dateUtc(event.created_at)}</td>
                        <td>
                          <Badge
                            tone={
                              event.source === "cron"
                                ? "green"
                                : event.source === "admin"
                                  ? "amber"
                                  : "neutral"
                            }
                          >
                            {resetSourceNames[event.source]}
                          </Badge>
                        </td>
                        <td>{bytes(event.used_upload)}</td>
                        <td>{bytes(event.used_download)}</td>
                        <td>{resetPolicyNames[event.reset_policy]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty
                title="暂无重置记录"
                description="自动重置、续费码生效或管理员重置后，相应记录会显示在这里。"
              />
            )}
            <Pager
              page={page}
              count={history.data?.length ?? 0}
              onChange={setPage}
            />
          </QueryState>
        </Panel>
      </details>
    </div>
  );
}

function trafficBytes(value: number): string {
  if (value === 0) return "0 B";
  const unit = Math.min(Math.floor(Math.log(value) / Math.log(1024)), 5);
  return (
    (value / 1024 ** unit).toFixed(2) +
    " " +
    ["B", "KB", "MB", "GB", "TB", "PB"][unit]
  );
}
