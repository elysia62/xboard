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
  const [range, setRange] = useState("1");
  const today = new Date().toISOString().slice(0, 10);
  const [custom, setCustom] = useState({
    start: new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10),
    end: today,
  });
  const [draft, setDraft] = useState(custom);
  const now = Date.now();
  const dates = new URLSearchParams({
    kind,
    start:
      range === "custom"
        ? custom.start
        : new Date(now - (Number(range) - 1) * 86400000)
            .toISOString()
            .slice(0, 10),
    end: range === "custom" ? custom.end : today,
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
      action={
        <div className="dashboard-range-controls">
          <select
            className="dashboard-range"
            aria-label={`${title}时间范围`}
            value={range}
            onChange={(event) => setRange(event.target.value)}
          >
            <option value={1}>今天</option>
            <option value={7}>最近7天</option>
            <option value={30}>最近30天</option>
            <option value="custom">自定义范围</option>
          </select>
          {range === "custom" && (
            <details className="dashboard-date-range">
              <summary aria-label={title + "选择日期范围"}>
                {custom.start} – {custom.end}
              </summary>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  setCustom(draft);
                  event.currentTarget
                    .closest("details")
                    ?.removeAttribute("open");
                }}
              >
                <label>
                  开始日期（UTC）
                  <input
                    type="date"
                    className="input"
                    required
                    value={draft.start}
                    max={draft.end || undefined}
                    onChange={(event) =>
                      setDraft({ ...draft, start: event.target.value })
                    }
                  />
                </label>
                <label>
                  结束日期（UTC）
                  <input
                    type="date"
                    className="input"
                    required
                    value={draft.end}
                    min={draft.start || undefined}
                    onChange={(event) =>
                      setDraft({ ...draft, end: event.target.value })
                    }
                  />
                </label>
                <button type="submit" className="button button-primary">
                  查询排名
                </button>
              </form>
            </details>
          )}
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v6l3 2" />
          </svg>
        </div>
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
