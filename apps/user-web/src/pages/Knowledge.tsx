import "./UserPages.css";
import { useState } from "react";
import { DocumentDrawer } from "./DocumentDrawer";
import { USER, type KnowledgeArticle } from "@xboard/api-client";
import { useQuery, Panel, Input, Button, QueryState, Empty } from "@xboard/ui";

export function Knowledge() {
  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");
  const query = useQuery<KnowledgeArticle[]>(
    USER +
      "/knowledge/fetch?language=zh-CN&keyword=" +
      encodeURIComponent(keyword),
  );
  const [selected, setSelected] = useState<number | null>(null);
  const items = query.data ?? [];
  return (
    <div className="user-page user-knowledge">
      <form
        className="user-knowledge-search"
        onSubmit={(event) => {
          event.preventDefault();
          if (keyword === search.trim()) query.reload();
          else setKeyword(search.trim());
        }}
      >
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="使用文档"
          aria-label="使用文档"
          maxLength={255}
        />
        <Button type="submit" variant="secondary">
          搜索
        </Button>
      </form>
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
                  <Panel
                    title={group || "未分类"}
                    key={group}
                    className="user-document-group"
                  >
                    {items
                      .filter((article) => article.category === group)
                      .map((article) => (
                        <button
                          type="button"
                          className="user-document-row"
                          key={article.id}
                          onClick={() => setSelected(article.id)}
                          aria-label={"阅读指南：" + article.title}
                        >
                          <span>
                            <strong>{article.title}</strong>
                            <time
                              dateTime={new Date(
                                article.updated_at * 1000,
                              ).toISOString()}
                            >
                              {new Date(
                                article.updated_at * 1000,
                              ).toLocaleDateString("sv-SE")}
                            </time>
                          </span>
                        </button>
                      ))}
                  </Panel>
                ),
              )}
            </div>
          ) : (
            <Empty title={keyword ? "没有匹配的文档" : "暂无使用文档"} />
          )}
        </QueryState>
      </div>
      {selected !== null && (
        <DocumentDrawer
          key={selected}
          id={selected}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}
