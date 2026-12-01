import {
  ADMIN,
  type Overview,
  type TrafficDay,
  type AdminNode,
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
  const stats = useQuery<Overview>(ADMIN + "/stat/overview"),
    traffic = useQuery<TrafficDay[]>(ADMIN + "/stat/traffic"),
    nodes = useQuery<AdminNode[]>(ADMIN + "/server/manage/getNodes");
  const refresh = () => {
    stats.reload();
    traffic.reload();
    nodes.reload();
  };
  return (
    <>
      <PageHeader
        eyebrow="THE BIG PICTURE"
        title="每一次连接，尽在掌握。"
        description="查看站点运行情况，为用户分配套餐并管理续费码。"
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
              label="累计用户"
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
              label="今日流量用量"
              value={bytes(stats.data.today_traffic)}
              detail="按 UTC 日期汇总"
              icon="chart"
            />
          </div>
        )}
      </QueryState>
      <div className="grid-main">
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
      </div>

      <Panel
        title="账户与续费"
        description="先建立套餐模板，再为用户分配权益；用户凭续费码延长当前套餐。"
        className="section-gap"
      >
        <div className="quick-actions">
          <button className="quick-action" onClick={() => navigate("/users")}>
            <Icon name="users" />
            分配套餐
          </button>
          <button
            className="quick-action"
            onClick={() => navigate("/renewal-codes")}
          >
            <Icon name="gift" />
            管理续费码
          </button>
          <button className="quick-action" onClick={() => navigate("/plans")}>
            <Icon name="layers" />
            套餐模板
          </button>
        </div>
      </Panel>
    </>
  );
}
