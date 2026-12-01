import { useState } from "react";
import {
  USER,
  type UserProfile,
  type Notice,
  type Plan,
  type SiteConfig,
} from "@xboard/api-client";
import { useQuery, Panel, Button, Icon, QueryState, Empty } from "@xboard/ui";
import "./UserPages.css";
import { AnnouncementCarousel } from "./AnnouncementCarousel";
import { userDate } from "./user-date";
import { ShortcutIcon } from "./ShortcutIcon";
import { QuickSubscription } from "./QuickSubscription";

export function Dashboard({
  user,
  navigate,
}: {
  user: UserProfile;
  navigate: (to: string) => void;
}) {
  const [quickSubscription, setQuickSubscription] = useState(false);
  const notices = useQuery<Notice[]>(USER + "/notice/fetch"),
    plans = useQuery<Plan[]>(USER + "/plan/fetch");
  const site = useQuery<SiteConfig>("/api/v1/guest/comm/config");
  const plan = plans.data?.find((item) => item.id === user.plan_id);
  const used = user.u + user.d;
  const percent = Math.min(
    100,
    Math.floor((used / Math.max(user.transfer_enable, 1)) * 100),
  );
  const expired =
    user.expired_at !== null && user.expired_at <= Date.now() / 1000;
  return (
    <div className="user-page user-dashboard">
      <QueryState
        loading={notices.loading}
        error={notices.error}
        retry={notices.reload}
      >
        {notices.data && <AnnouncementCarousel notices={notices.data} />}
      </QueryState>
      <Panel title="我的订阅" className="user-dashboard-subscription">
        {user.plan_id ? (
          <>
            <div className="user-plan-name">{plan?.name ?? "当前套餐"}</div>
            <div
              className={`user-plan-expiry${expired ? " user-plan-expired" : ""}`}
            >
              {user.expired_at === null
                ? "该订阅长期有效"
                : expired
                  ? "已过期"
                  : `于 ${userDate(user.expired_at)} 到期，距离到期还有 ${Math.floor((user.expired_at - Date.now() / 1000) / 86400)} 天。`}
              {user.expired_at !== null &&
                !expired &&
                user.reset_traffic_method !== "never" &&
                user.next_reset_at !== null && (
                  <>
                    {" "}
                    已用流量将在{" "}
                    {userDate(user.next_reset_at, true).slice(0, -3)} 重置
                  </>
                )}
            </div>
            <div className="user-usage-progress">
              <div
                className="progress"
                role="progressbar"
                aria-label="本周期流量使用比例"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(percent)}
              >
                <span
                  style={{
                    width: `${percent}%`,
                    background:
                      percent >= 100
                        ? "#d03050"
                        : percent >= 70
                          ? "#f0a020"
                          : "#18a058",
                  }}
                />
              </div>
              <span>{percent}%</span>
            </div>
            <div>
              已用 {(used / 1024 ** 3).toFixed(2)} GB / 总计{" "}
              {(user.transfer_enable / 1024 ** 3).toFixed(2)} GB
            </div>
            {expired && (
              <Button
                className="section-gap"
                onClick={() => navigate("/renewal")}
              >
                兑换续费
              </Button>
            )}
          </>
        ) : (
          <div className="user-empty-subscription">
            <Empty title="暂无套餐" description="请联系管理员开通套餐权益。" />
            <Button variant="secondary" onClick={() => navigate("/knowledge")}>
              查看使用指南
            </Button>
          </div>
        )}
      </Panel>
      <Panel title="捷径" className="user-shortcuts-panel section-gap">
        <div className="user-shortcuts">
          {(
            [
              [
                "/knowledge",
                "查看教程",
                `学习如何使用 ${site.data?.site_name ?? "Xboard"}`,
                "book",
              ],
              [
                "/subscription",
                "一键订阅",
                "快速将节点导入对应客户端进行使用",
                "rss",
              ],
              ["/renewal", "兑换续费", "使用续费码延长当前订阅", "gift"],
            ] as const
          ).map(([path, title, description, icon]) => (
            <button
              type="button"
              className="user-shortcut"
              key={path}
              onClick={() =>
                path === "/subscription"
                  ? setQuickSubscription(true)
                  : navigate(path)
              }
            >
              <span>
                <span className="user-shortcut-title">{title}</span>
                <span className="user-shortcut-description">{description}</span>
              </span>
              {icon === "gift" ? (
                <Icon name="gift" size={30} />
              ) : (
                <ShortcutIcon name={icon} />
              )}
            </button>
          ))}
        </div>
      </Panel>
      {site.data?.telegram_url && (
        <Panel
          title="Telegram 讨论组"
          className="user-telegram-card section-gap"
          action={
            <a
              className="button button-primary user-telegram-join"
              href={site.data.telegram_url}
            >
              立即加入
            </a>
          }
        >
          {null}
        </Panel>
      )}
      {quickSubscription && (
        <QuickSubscription
          onClose={() => setQuickSubscription(false)}
          navigate={navigate}
        />
      )}
    </div>
  );
}
