import "./UserPages.css";
import { useState } from "react";
import {
  USER,
  type TrafficDay,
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
  const daily = useQuery<TrafficDay[]>(USER + "/stat/getTrafficLog");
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
    <div className="user-page">
      <Panel>
        <p className="user-traffic-notice">
          流量明细显示最近 30 个有记录日期的数据。
        </p>
        <QueryState
          loading={daily.loading}
          error={daily.error}
          retry={daily.reload}
        >
          {daily.data?.length ? (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>记录日期（UTC）</th>
                    <th>折算上传</th>
                    <th>折算下载</th>
                    <th>总计</th>
                  </tr>
                </thead>
                <tbody>
                  {daily.data.map((day) => (
                    <tr key={day.day}>
                      <td>
                        {new Date(day.day * 1000).toISOString().slice(0, 10)}
                      </td>
                      <td>{bytes(day.u)}</td>
                      <td>{bytes(day.d)}</td>
                      <td>{bytes(day.u + day.d)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="暂无数据" />
          )}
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
