import { useMemo, useState } from "react";
import { USER, type SubscriptionNode } from "@xboard/api-client";
import {
  Badge,
  Button,
  Empty,
  Field,
  Input,
  PageHeader,
  Panel,
  QueryState,
  useQuery,
} from "@xboard/ui";
import "./UserPages.css";

export function nodeProtocol(node: SubscriptionNode): string {
  const protocol =
    node.protocol === "shadowsocks" && node.cipher.startsWith("2022-")
      ? "SS2022"
      : node.protocol === "socks"
        ? "SOCKS5"
        : node.protocol === "http"
          ? node.tls.enabled
            ? "HTTPS"
            : "HTTP"
          : node.protocol.toUpperCase();
  return protocol + (node.tls.reality_public_key ? " / Reality" : "");
}

export function Nodes() {
  const query = useQuery<SubscriptionNode[]>(USER + "/server/fetch");
  const [search, setSearch] = useState("");
  const [protocol, setProtocol] = useState("");
  const protocols = [...new Set(query.data?.map(nodeProtocol) ?? [])];
  const items = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return (query.data ?? []).filter(
      (node) =>
        (!protocol || nodeProtocol(node) === protocol) &&
        (!keyword ||
          [node.name, ...node.tags].some((value) =>
            value.toLowerCase().includes(keyword),
          )),
    );
  }, [query.data, protocol, search]);
  return (
    <div className="user-page">
      <PageHeader
        title="节点列表"
        description="查看当前套餐可用的节点与标签。"
        action={
          <Button variant="secondary" onClick={query.reload}>
            刷新节点
          </Button>
        }
      />
      <Panel>
        <div className="user-node-filters">
          <Field label="搜索节点">
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="节点名称或标签"
              maxLength={255}
            />
          </Field>
          <Field label="节点协议">
            <select
              value={protocol}
              onChange={(event) => setProtocol(event.target.value)}
            >
              <option value="">全部协议</option>
              {protocols.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </Field>
          {(search || protocol) && (
            <Button
              variant="ghost"
              onClick={() => {
                setSearch("");
                setProtocol("");
              }}
            >
              清除筛选
            </Button>
          )}
        </div>
        <QueryState
          loading={query.loading}
          error={query.error}
          retry={query.reload}
        >
          {items.length ? (
            <>
              <p className="user-muted user-node-count" role="status">
                显示 {items.length} / {query.data?.length ?? 0} 个节点
              </p>
              <div className="user-node-list">
                <div className="user-node-heading" aria-hidden="true">
                  <span>名称</span>
                  <span>标签</span>
                  <span>协议</span>
                </div>
                {items.map((node) => (
                  <article key={node.id} className="user-node-row">
                    <strong>{node.name}</strong>
                    <div className="user-node-tags">
                      {node.tags.length ? (
                        node.tags.map((tag, index) => (
                          <Badge key={index}>{tag}</Badge>
                        ))
                      ) : (
                        <span>—</span>
                      )}
                    </div>
                    <Badge>{nodeProtocol(node)}</Badge>
                  </article>
                ))}
              </div>
            </>
          ) : (
            <Empty
              title={query.data?.length ? "没有匹配的节点" : "暂无可用线路"}
              description={
                query.data?.length
                  ? "请调整节点名称、标签或协议筛选。"
                  : "开通有效套餐后，将显示你可以使用的线路。"
              }
            />
          )}
        </QueryState>
      </Panel>
    </div>
  );
}
