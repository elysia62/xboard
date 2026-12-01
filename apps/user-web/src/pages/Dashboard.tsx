import {
  USER,
  type UserProfile,
  type Notice,
  type Plan,
  type TrafficDay,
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
  Empty,
  TrafficChart,
  bytes,
  date,
  dateUtc,
  resetPolicyNames,
  NoticeContent,
} from "@xboard/ui";

export function Dashboard({
  user,
  navigate,
}: {
  user: UserProfile;
  navigate: (to: string) => void;
}) {
  const traffic = useQuery<TrafficDay[]>(USER + "/stat/getTrafficLog"),
    notices = useQuery<Notice[]>(USER + "/notice/fetch"),
    plans = useQuery<Plan[]>(USER + "/plan/fetch");
  const plan = plans.data?.find((p) => p.id === user.plan_id),
    used = user.u + user.d,
    percent = Math.min(100, (used / Math.max(user.transfer_enable, 1)) * 100),
    active =
      user.plan_id !== null &&
      (user.expired_at === null || user.expired_at > Date.now() / 1000) &&
      used < user.transfer_enable;
  return (
    <>
      <PageHeader
        eyebrow="YOUR SPACE, CONNECTED"
        title="今天，也保持连接。"
        description="在这里查看你的订阅、用量与账户动态。"
        action={
          <Button variant="secondary" onClick={() => navigate("/subscription")}>
            <Icon name="globe" size={16} />
            管理订阅
          </Button>
        }
      />
      <section className="hero">
        <div>
          <span className="eyebrow">
            {active ? "READY WHEN YOU ARE" : "YOUR NEXT CONNECTION"}
          </span>
          <h2>
            {active
              ? "世界很大，下一站由你决定。"
              : "你的下一段连接，从这里开始。"}
          </h2>
          <p>
            {active
              ? "复制订阅链接，在你喜欢的客户端中开启连接。"
              : user.plan_id
                ? "使用管理员提供的续费码延长有效期，或联系管理员核对用量。"
                : "管理员分配套餐后即可使用订阅；如需开通，请联系管理员。"}
          </p>
          <Button
            onClick={() =>
              navigate(
                active
                  ? "/subscription"
                  : user.plan_id
                    ? "/renewal"
                    : "/knowledge",
              )
            }
          >
            {active ? "获取订阅" : user.plan_id ? "兑换续费" : "查看使用指南"}
            <Icon name="arrow" size={16} />
          </Button>
        </div>
        <div className="hero-art">
          <Icon name="globe" size={94} />
        </div>
      </section>
      <div className="stats-grid">
        <Stat
          label="剩余流量"
          value={bytes(Math.max(0, user.transfer_enable - used))}
          detail={`套餐总量 ${bytes(user.transfer_enable)}`}
          icon="chart"
        />
        <Stat
          label="有效期至"
          value={user.plan_id ? date(user.expired_at) : "未订阅"}
          detail={user.plan_id ? "账户权益到期时间" : "等待管理员分配套餐"}
          icon="layers"
        />

        <Stat
          label="套餐限速"
          value={
            user.plan_id
              ? user.speed_limit
                ? `${user.speed_limit} Mbps`
                : "不限速"
              : "—"
          }
          detail="以管理员分配的权益为准"
          icon="layers"
        />

        <Stat
          label="设备额度"
          value={user.plan_id ? user.device_limit || "不限" : "—"}
          detail="按节点支持的在线 IP 策略执行"
          icon="globe"
        />
      </div>
      <div className="grid-main">
        <div className="stack">
          <Panel
            title="流量概览"
            description="最近 14 个有记录的日期"
            action={<Badge>每日统计</Badge>}
          >
            <QueryState
              loading={traffic.loading}
              error={traffic.error}
              retry={traffic.reload}
            >
              <TrafficChart data={traffic.data ?? []} />
            </QueryState>
          </Panel>
          <Panel title="快速开始">
            <div className="quick-actions">
              <button
                className="quick-action"
                onClick={() => navigate("/subscription")}
              >
                <Icon name="download" />
                获取订阅
              </button>
              <button
                className="quick-action"
                onClick={() => navigate("/renewal")}
              >
                <Icon name="layers" />
                兑换续费
              </button>
              <button
                className="quick-action"
                onClick={() => navigate("/knowledge")}
              >
                <Icon name="message" />
                使用指南
              </button>
            </div>
          </Panel>
        </div>
        <div className="stack">
          <Panel
            title="当前套餐"
            action={
              <Badge tone={active ? "green" : "neutral"}>
                {active ? "使用中" : "未激活"}
              </Badge>
            }
          >
            <h2>{plan?.name ?? (user.plan_id ? "我的订阅" : "暂无套餐")}</h2>
            <div className="divider" />
            <div className="progress-header">
              <span>本周期已用</span>
              <strong>
                {percent.toFixed(1)}
                <small>%</small>
              </strong>
            </div>
            <div className="progress">
              <span
                className={percent > 85 ? "warning" : ""}
                style={{ width: `${percent}%` }}
              />
            </div>
            <div className="progress-footer">
              <span>{bytes(used)} 已用</span>
              <span>{bytes(user.transfer_enable)} 总量</span>
            </div>
            <dl className="detail-list">
              <div>
                <dt>重置策略</dt>
                <dd>
                  {user.plan_id
                    ? resetPolicyNames[user.reset_traffic_method]
                    : "未订阅"}
                </dd>
              </div>
              <div>
                <dt>下次流量重置（UTC）</dt>
                <dd>
                  {user.plan_id &&
                  user.expired_at !== null &&
                  user.expired_at > Date.now() / 1000
                    ? dateUtc(user.next_reset_at)
                    : "无自动重置计划"}
                </dd>
              </div>
              <div>
                <dt>套餐限速</dt>
                <dd>
                  {user.speed_limit ? `${user.speed_limit} Mbps` : "不限速"}
                </dd>
              </div>
            </dl>
            <Button
              variant="ghost"
              className="full-width"
              onClick={() => navigate("/traffic")}
            >
              查看流量与重置历史
            </Button>
            <div className="divider" />
            <Button
              variant="secondary"
              className="full-width"
              onClick={() => navigate(user.plan_id ? "/renewal" : "/knowledge")}
            >
              {user.plan_id ? "使用续费码" : "查看使用指南"}
            </Button>
          </Panel>
          <Panel
            title="站点公告"
            description="服务更新与最新消息"
            action={
              <Button variant="ghost" onClick={() => navigate("/notices")}>
                查看全部公告
              </Button>
            }
          >
            <QueryState
              loading={notices.loading}
              error={notices.error}
              retry={notices.reload}
            >
              {notices.data?.length ? (
                notices.data.slice(0, 3).map((n) => (
                  <article className="notice-item" key={n.id}>
                    <h3>{n.title}</h3>
                    <NoticeContent notice={n} compact />
                    <time>{date(n.created_at)}</time>
                  </article>
                ))
              ) : (
                <Empty
                  title="暂时没有公告"
                  description="新的服务消息会在这里发布。"
                />
              )}
            </QueryState>
          </Panel>
        </div>
      </div>
    </>
  );
}
