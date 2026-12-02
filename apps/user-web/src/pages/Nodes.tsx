import { useEffect, useId, useState } from "react";
import { USER, type UserNodeStatus } from "@xboard/api-client";
import { Alert, QueryState, useQuery } from "@xboard/ui";
import "./Nodes.css";

function NodeHelp({ text }: { text: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <span className="node-help">
      <button
        type="button"
        aria-label={text}
        aria-describedby={open ? id : undefined}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") setOpen(true);
        }}
        onPointerLeave={(event) => {
          if (
            event.pointerType === "mouse" &&
            !event.currentTarget.matches(":focus-visible")
          )
            setOpen(false);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d="M11 18h2v-2h-2zm1-16A10 10 0 0 0 2 12a10 10 0 0 0 10 10a10 10 0 0 0 10-10A10 10 0 0 0 12 2m0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8s8 3.59 8 8s-3.59 8-8 8m0-14a4 4 0 0 0-4 4h2a2 2 0 0 1 2-2a2 2 0 0 1 2 2c0 2-3 1.75-3 5h2c0-2.25 3-2.5 3-5a4 4 0 0 0-4-4" />
        </svg>
      </button>
      {open && (
        <span className="node-help-message" id={id} role="tooltip">
          {text}
        </span>
      )}
    </span>
  );
}

export function NodeStatusList({ nodes }: { nodes: UserNodeStatus[] }) {
  return (
    <div className="node-status-list" role="table" aria-label="节点状态">
      <div className="node-status-heading" role="row">
        <span role="columnheader">名称</span>
        <span role="columnheader">
          状态 <NodeHelp text="五分钟内节点在线情况" />
        </span>
        <span role="columnheader">
          倍率 <NodeHelp text="使用的流量将乘以倍率进行扣除" />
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

export function Nodes() {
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
          <Alert kind="info">没有可用节点，如果您未订阅或已过期请续费。</Alert>
        )}
      </QueryState>
    </div>
  );
}
