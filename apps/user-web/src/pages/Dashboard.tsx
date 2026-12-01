import {
  USER,
  type UserProfile,
  type Notice,
  type Plan,
} from "@xboard/api-client";
import {
  useQuery,
  PageHeader,
  Panel,
  Button,
  Icon,
  Badge,
  QueryState,
  Empty,
  bytes,
  date,
  dateUtc,
  resetPolicyNames,
  NoticeContent,
} from "@xboard/ui";
import "./UserPages.css";

export function Dashboard({
  user,
  navigate,
}: {
  user: UserProfile;
  navigate: (to: string) => void;
}) {
  const notices = useQuery<Notice[]>(USER + "/notice/fetch"),
    plans = useQuery<Plan[]>(USER + "/plan/fetch");
  const plan = plans.data?.find((p) => p.id === user.plan_id),
    used = user.u + user.d,
    percent = Math.min(100, (used / Math.max(user.transfer_enable, 1)) * 100),
    expired = user.expired_at !== null && user.expired_at <= Date.now() / 1000,
    active = user.plan_id !== null && !expired && used < user.transfer_enable;
  const state = !user.plan_id
    ? "未订阅"
    : expired
      ? "已过期"
      : used >= user.transfer_enable
        ? "流量已用尽"
        : "使用中";
  return (
    <div className="user-page">
      <PageHeader title="仪表盘" description="查看订阅状态与站点公告。" />
      <div className="user-page-stack">
        <Panel
          title="公告"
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
              <div className="user-notice-list">
                {notices.data.slice(0, 2).map((notice) => (
                  <article className="user-notice" key={notice.id}>
                    <div className="user-list-heading">
                      <h3>{notice.title}</h3>
                      <time>{date(notice.created_at)}</time>
                    </div>
                    <NoticeContent notice={notice} compact />
                  </article>
                ))}
              </div>
            ) : (
              <Empty title="暂无公告" />
            )}
          </QueryState>
        </Panel>
        <Panel
          title="我的订阅"
          action={
            <Badge tone={active ? "green" : expired ? "amber" : "neutral"}>
              {state}
            </Badge>
          }
        >
          {user.plan_id ? (
            <div className="user-page-stack">
              <div className="user-list-heading">
                <div>
                  <h3 className="user-plan-name">{plan?.name ?? "当前套餐"}</h3>
                  <p className="user-muted">
                    {user.expired_at === null
                      ? "该订阅长期有效"
                      : `${date(user.expired_at)} ${expired ? "已到期" : "到期"}`}
                  </p>
                </div>
                <Button onClick={() => navigate("/subscription")}>
                  获取订阅
                </Button>
              </div>
              <div>
                <div className="progress-header">
                  <span>
                    已用 {bytes(used)} / 总计 {bytes(user.transfer_enable)}
                  </span>
                  <span>{percent.toFixed(1)}%</span>
                </div>
                <div
                  className="progress"
                  role="progressbar"
                  aria-label="本周期流量使用比例"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(percent)}
                >
                  <span
                    className={percent > 85 ? "warning" : ""}
                    style={{ width: `${percent}%` }}
                  />
                </div>
              </div>
              <dl className="user-summary">
                <div>
                  <dt>剩余流量</dt>
                  <dd>{bytes(Math.max(0, user.transfer_enable - used))}</dd>
                </div>
                <div>
                  <dt>重置策略</dt>
                  <dd>{resetPolicyNames[user.reset_traffic_method]}</dd>
                </div>
                <div>
                  <dt>下次流量重置（UTC）</dt>
                  <dd>
                    {user.expired_at !== null &&
                    !expired &&
                    user.reset_traffic_method !== "never"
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
                <div>
                  <dt>设备额度</dt>
                  <dd>{user.device_limit || "不限"}</dd>
                </div>
              </dl>
            </div>
          ) : (
            <div className="user-empty-subscription">
              <Empty
                title="暂无套餐"
                description="管理员分配套餐后即可获取订阅。请联系管理员开通。"
              />
              <Button
                variant="secondary"
                onClick={() => navigate("/knowledge")}
              >
                查看使用指南
              </Button>
            </div>
          )}
        </Panel>
        <Panel title="捷径" className="user-shortcuts-panel">
          <div className="user-shortcuts">
            {(
              [
                [
                  "/knowledge",
                  "查看教程",
                  "订阅导入与客户端使用说明",
                  "layers",
                ],
                [
                  "/subscription",
                  "获取订阅",
                  "复制订阅地址或下载客户端配置",
                  "download",
                ],
                [
                  "/renewal",
                  "兑换续费",
                  "使用管理员提供的续费码延长套餐",
                  "gift",
                ],
                [
                  "/traffic",
                  "查看流量与重置历史",
                  "查询每日用量与流量重置记录",
                  "chart",
                ],
              ] as const
            ).map(([path, title, description, icon]) => (
              <button
                className="user-shortcut"
                key={path}
                onClick={() => navigate(path)}
              >
                <Icon name={icon} size={20} />
                <span>
                  <strong>{title}</strong>
                  <small>{description}</small>
                </span>
                <Icon name="arrow" size={16} />
              </button>
            ))}
          </div>
        </Panel>
      </div>
    </div>
  );
}
