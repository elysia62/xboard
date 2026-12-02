import { useEffect } from "react";
import { TableHelp } from "./TableHelp";
import { USER, type UserNodeStatus } from "@xboard/api-client";
import { QueryState, useQuery } from "@xboard/ui";
import "./Nodes.css";

export function NodeStatusList({ nodes }: { nodes: UserNodeStatus[] }) {
  return (
    <div className="node-status-list" role="table" aria-label="节点状态">
      <div className="node-status-heading" role="row">
        <span role="columnheader">名称</span>
        <span role="columnheader">
          状态 <TableHelp text="五分钟内节点在线情况" />
        </span>
        <span role="columnheader">
          倍率 <TableHelp text="使用的流量将乘以倍率进行扣除" />
        </span>
        <span role="columnheader">标签</span>
      </div>
      {nodes.map((node) => (
        <div className="node-status-row" role="row" key={node.id}>
          <span role="cell">{node.name}</span>
          <span role="cell" aria-label={node.online ? "在线" : "离线"}>
            <span
              className={`node-status-dot ${node.online ? "online" : "offline"}`}
              title={node.online ? "在线" : "离线"}
            />
          </span>
          <span role="cell">
            <span className="node-status-tag">{node.rate_bps / 10000} x</span>
          </span>
          <span className="node-status-tags" role="cell">
            {node.tags.length
              ? node.tags.map((tag, index) => (
                  <span className="node-status-tag" key={index}>
                    {tag}
                  </span>
                ))
              : "-"}
          </span>
        </div>
      ))}
    </div>
  );
}

export function Nodes({ canRenew }: { canRenew: boolean }) {
  const query = useQuery<UserNodeStatus[]>(USER + "/server/status");
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") query.reload();
    };
    const timer = setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [query.reload]);
  return (
    <div className="user-page">
      <QueryState
        loading={query.loading && !query.data}
        error={query.error}
        retry={query.reload}
      >
        {query.data?.length ? (
          <NodeStatusList nodes={query.data} />
        ) : (
          <div className="user-node-empty" role="status">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z"
              />
            </svg>
            <span>
              没有可用节点，如果您未订阅或已过期请
              {canRenew ? (
                <>
                  {" "}
                  <a href="/renewal">兑换续费</a>
                </>
              ) : (
                "联系管理员"
              )}
              。
            </span>
          </div>
        )}
      </QueryState>
    </div>
  );
}
