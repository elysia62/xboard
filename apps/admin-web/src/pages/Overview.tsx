import { useState } from "react";
import { DashboardTraffic } from "./DashboardTraffic";
import {
  ADMIN,
  type Overview,
  type TrafficDay,
  type AdminNode,
  type SystemStatus,
} from "@xboard/api-client";
import {
  useQuery,
  PageHeader,
  Panel,
  Stat,
  Button,
  Icon,
  Badge,
  QueryState,
  TrafficChart,
  Empty,
  bytes,
} from "@xboard/ui";

export function OverviewPage({ navigate }: { navigate: (to: string) => void }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const stats = useQuery<Overview>(ADMIN + "/stat/overview"),
    traffic = useQuery<TrafficDay[]>(ADMIN + "/stat/traffic"),
    nodes = useQuery<AdminNode[]>(ADMIN + "/server/manage/getNodes"),
    tasks = useQuery<SystemStatus>(ADMIN + "/system/status");
  const refresh = () => {
    stats.reload();
    traffic.reload();
    nodes.reload();
    tasks.reload();
    setRefreshKey((value) => value + 1);
  };
  return (
    <>
      <PageHeader
        title="仪表盘"
        description="查看用户、流量和节点的运行情况。"
        action={
          <Button variant="secondary" onClick={refresh}>
            <Icon name="refresh" size={16} />
            刷新数据
          </Button>
        }
      />
      <QueryState
        loading={stats.loading}
        error={stats.error}
        retry={stats.reload}
      >
        {stats.data && (
          <div className="stats-grid">
            <Stat
              label="总用户"
              value={stats.data.users.toLocaleString()}
              detail={`${stats.data.active_users} 位用户持有有效套餐`}
              icon="users"
            />
            <Stat
              label="在线用户"
              value={stats.data.online_users.toLocaleString()}
              detail="最近 3 分钟有在线上报"
              icon="globe"
            />
            <Stat
              label="今日续费"
              value={stats.data.renewals_today.toLocaleString()}
              detail="成功兑换续费码次数 · UTC"
              icon="gift"
            />
            <Stat
              label="今日流量"
              value={bytes(stats.data.today_traffic)}
              detail="按 UTC 日期汇总"
              icon="chart"
            />
          </div>
        )}
      </QueryState>
      <div className="section-gap">
        <Panel
          title="流量趋势"
          description="最近 14 个有记录的日期"
          action={
            <Button variant="ghost" onClick={() => navigate("/traffic")}>
              查看统计
              <Icon name="arrow" size={14} />
            </Button>
          }
        >
          <QueryState
            loading={traffic.loading}
            error={traffic.error}
            retry={traffic.reload}
          >
            <TrafficChart data={traffic.data ?? []} />
          </QueryState>
        </Panel>
      </div>
      <div className="grid-2 section-gap">
        <DashboardTraffic kind="node" refreshKey={refreshKey} />
        <DashboardTraffic kind="user" refreshKey={refreshKey} />
      </div>
      <div className="grid-2 section-gap">
        <Panel
          title="节点状态"
          description="基于节点最近的流量或状态上报。"
          action={
            <Badge>
              {stats.data?.online_servers ?? 0} / {stats.data?.servers ?? 0}{" "}
              在线
            </Badge>
          }
        >
          <QueryState
            loading={nodes.loading}
            error={nodes.error}
            retry={nodes.reload}
          >
            {nodes.data?.length ? (
              <div className="stack-sm">
                {nodes.data.slice(0, 5).map((n) => (
                  <div key={n.id} className="session-item">
                    <div>
                      <strong className="text-small">{n.name}</strong>
                      <p className="session-meta">
                        {n.type.toUpperCase()} · {n.host}
                      </p>
                    </div>
                    <Badge
                      tone={
                        n.enabled &&
                        n.last_seen_at &&
                        n.last_seen_at > Date.now() / 1000 - 180
                          ? "green"
                          : "neutral"
                      }
                    >
                      {!n.enabled
                        ? "已停用"
                        : n.last_seen_at &&
                            n.last_seen_at > Date.now() / 1000 - 180
                          ? "在线"
                          : "无近期上报"}
                    </Badge>
                  </div>
                ))}
                <Button variant="ghost" onClick={() => navigate("/servers")}>
                  管理所有节点
                  <Icon name="arrow" size={14} />
                </Button>
              </div>
            ) : (
              <Empty
                title="尚未添加节点"
                description="先创建权限分组，再添加你的第一条线路。"
                action={
                  <Button
                    variant="secondary"
                    onClick={() => navigate("/servers")}
                  >
                    添加节点
                  </Button>
                }
              />
            )}
          </QueryState>
        </Panel>
        <Panel
          title="后台任务"
          description="最近一次任务执行状态"
          action={
            <Button variant="ghost" onClick={() => navigate("/tasks")}>
              查看全部
              <Icon name="arrow" size={14} />
            </Button>
          }
        >
          <QueryState
            loading={tasks.loading}
            error={tasks.error}
            retry={tasks.reload}
          >
            {tasks.data?.jobs.length ? (
              <div className="stack-sm">
                {tasks.data.jobs.map((job) => (
                  <div key={job.job} className="session-item">
                    <div>
                      <strong className="text-small">
                        {
                          {
                            traffic_reset: "流量重置",
                            cleanup: "记录清理",
                            mail: "邮件发送",
                          }[job.job]
                        }
                      </strong>
                      <p className="session-meta">
                        已执行 {job.total_runs} 次
                        {job.consecutive_failures
                          ? ` · 连续异常 ${job.consecutive_failures} 次`
                          : ""}
                      </p>
                    </div>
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
                      {job.running
                        ? "执行中"
                        : {
                            never: "尚未执行",
                            running: "执行中",
                            succeeded: "本批次完成",
                            partial: "部分完成",
                            failed: "执行失败",
                            abandoned: "执行中断",
                          }[job.status]}
                    </Badge>
                  </div>
                ))}
              </div>
            ) : (
              <Empty title="暂无任务记录" />
            )}
          </QueryState>
        </Panel>
      </div>
    </>
  );
}
