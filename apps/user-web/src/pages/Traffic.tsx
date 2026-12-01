import { useState } from "react";
import {
  USER,
  type TrafficDay,
  type TrafficResetEvent,
  type UserProfile,
} from "@xboard/api-client";
import {
  useQuery,
  PageHeader,
  Panel,
  Stat,
  Button,
  Badge,
  Empty,
  QueryState,
  Pager,
  TrafficChart,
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
    <>
      <PageHeader
        eyebrow="EVERY BYTE, IN VIEW"
        title="流量记录"
        description="查看当前周期用量、重置安排与历史记录。自动重置统一按 UTC 日历计算。"
        action={
          <Button
            variant="secondary"
            onClick={() => {
              history.reload();
              daily.reload();
              void onChange();
            }}
          >
            刷新流量记录
          </Button>
        }
      />
      <div className="stats-grid stats-three">
        <Stat
          label="本周期上传"
          value={bytes(user.u)}
          detail="重置时归零，历史记录仍保留"
          icon="chart"
        />
        <Stat
          label="本周期下载"
          value={bytes(user.d)}
          detail="以节点上报后的折算用量为准"
          icon="globe"
        />
        <Stat
          label="剩余流量"
          value={bytes(Math.max(0, user.transfer_enable - used))}
          detail={`套餐总量 ${bytes(user.transfer_enable)}`}
          icon="layers"
        />
      </div>
      <Panel
        title="当前重置安排"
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
      <Panel
        title="每日流量趋势"
        description="最近 30 个有记录日期的用量，按 UTC 日期统计。重置不会删除每日流量记录。"
        className="section-gap"
      >
        <QueryState
          loading={daily.loading}
          error={daily.error}
          retry={daily.reload}
        >
          <TrafficChart data={daily.data ?? []} />
        </QueryState>
      </Panel>
    </>
  );
}
