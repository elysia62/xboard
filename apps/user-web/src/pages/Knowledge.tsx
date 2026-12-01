import "./UserPages.css";
import { useState } from "react";
import { USER, type KnowledgeArticle } from "@xboard/api-client";
import {
  useQuery,
  PageHeader,
  Panel,
  Input,
  Badge,
  Button,
  QueryState,
  Empty,
  Modal,
  date,
} from "@xboard/ui";

export function Knowledge() {
  const [language, setLanguage] = useState("zh-CN");
  const languages = useQuery<string[]>(USER + "/knowledge/languages");
  const query = useQuery<KnowledgeArticle[]>(
    USER + "/knowledge/fetch?language=" + encodeURIComponent(language),
  );
  const [search, setSearch] = useState(""),
    [category, setCategory] = useState("");
  const [selected, setSelected] = useState<KnowledgeArticle | null>(null);
  const categories = [...new Set(query.data?.map((v) => v.category) ?? [])];
  const items =
    query.data?.filter(
      (v) =>
        (!category || v.category === category) &&
        (v.title + v.content).toLowerCase().includes(search.toLowerCase()),
    ) ?? [];
  return (
    <div className="user-page">
      <PageHeader
        title="使用文档"
        description="查阅客户端配置教程与常见问题。"
      />
      <Panel>
        <div className="filter-bar">
          <select
            value={language}
            aria-label="指南语言"
            onChange={(e) => {
              setLanguage(e.target.value);
              setCategory("");
              setSelected(null);
            }}
          >
            {[...new Set(["zh-CN", ...(languages.data ?? [])])].map((value) => (
              <option key={value} value={value}>
                {value === "zh-CN"
                  ? "简体中文"
                  : value === "en"
                    ? "English"
                    : value}
              </option>
            ))}
          </select>
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索指南"
            aria-label="搜索指南"
          />
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            aria-label="指南分类"
          >
            <option value="">全部分类</option>
            {categories.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </div>
      </Panel>
      <div className="section-gap">
        <QueryState
          loading={query.loading}
          error={query.error}
          retry={query.reload}
        >
          {items.length ? (
            <div className="user-documents">
              {[...new Set(items.map((article) => article.category))].map(
                (group) => (
                  <Panel title={group || "未分类"} key={group}>
                    {items
                      .filter((article) => article.category === group)
                      .map((article) => (
                        <article className="user-document-row" key={article.id}>
                          <div>
                            <h3>{article.title}</h3>
                            <time>最后更新 {date(article.updated_at)}</time>
                          </div>
                          <Button
                            variant="ghost"
                            onClick={() => setSelected(article)}
                          >
                            阅读指南
                          </Button>
                        </article>
                      ))}
                  </Panel>
                ),
              )}
            </div>
          ) : (
            <Panel>
              <Empty
                title={search || category ? "没有匹配的指南" : "暂无使用文档"}
                description="你也可以查看站点公告或联系管理员。"
              />
            </Panel>
          )}
        </QueryState>
      </div>
      {selected && (
        <Modal title={selected.title} wide onClose={() => setSelected(null)}>
          <div className="stack">
            <div className="row-between">
              <Badge>{selected.category}</Badge>
              <span className="tiny muted">
                {date(selected.updated_at)} 更新
              </span>
            </div>
            <div className="article-content">{selected.content}</div>
          </div>
        </Modal>
      )}
    </div>
  );
}
