import { useEffect, useRef, useState } from "react";
import { ADMIN } from "@xboard/api-client";
import type { TrafficStatistics } from "@xboard/contracts";
import { Panel, QueryState, Empty, useQuery, bytes } from "@xboard/ui";
import "./Overview.css";

export function DashboardTraffic({
  kind,
  refreshKey,
}: {
  kind: "node" | "user";
  refreshKey: number;
}) {
  const [days, setDays] = useState(1);
  const now = Date.now();
  const dates = new URLSearchParams({
    kind,
    start: new Date(now - (days - 1) * 86400000).toISOString().slice(0, 10),
    end: new Date(now).toISOString().slice(0, 10),
    page: "1",
  });
  const query = useQuery<TrafficStatistics>(ADMIN + "/stat/ranking?" + dates);
  const previousRefresh = useRef(refreshKey);
  useEffect(() => {
    if (previousRefresh.current !== refreshKey) {
      previousRefresh.current = refreshKey;
      query.reload();
    }
  }, [refreshKey, query.reload]);
  const title = kind === "node" ? "节点流量排行" : "用户流量排行";
  const rows = query.data?.rows ?? [];
  const max = Math.max(...rows.map((row) => row.total), 1);
  return (
    <Panel
      className="dashboard-ranking-panel"
      title={title}
      description="折算流量 · UTC"
      action={
        <select
          className="dashboard-range"
          aria-label={`${title}时间范围`}
          value={days}
          onChange={(event) => setDays(Number(event.target.value))}
        >
          <option value={1}>今天</option>
          <option value={7}>最近 7 天</option>
          <option value={30}>最近 30 天</option>
        </select>
      }
    >
      <QueryState
        loading={query.loading}
        error={query.error}
        retry={query.reload}
      >
        {rows.length ? (
          <ol className="dashboard-ranking">
            {rows.map((row) => (
              <li key={row.id}>
                <div>
                  <div className="dashboard-rank-label">
                    <span title={row.name}>{row.name}</span>
                  </div>
                  <div className="dashboard-rank-value">
                    <progress
                      max={max}
                      value={row.total}
                      aria-label={`${row.name}：${bytes(row.total)}`}
                    />
                    <span>{bytes(row.total)}</span>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <Empty
            title="暂无流量数据"
            description="所选日期的流量上报会显示在这里。"
          />
        )}
      </QueryState>
    </Panel>
  );
}
