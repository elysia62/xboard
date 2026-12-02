import "./UserPages.css";
import { useState } from "react";
import { DocumentDrawer } from "./DocumentDrawer";
import {
  USER,
  type KnowledgeCatalog,
  type PublishedKnowledgeArticle,
} from "@xboard/api-client";
import { useQuery, Panel, Input, Button, QueryState, Alert } from "@xboard/ui";

export function Knowledge() {
  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");
  const query = useQuery<KnowledgeCatalog>(
    USER +
      "/knowledge/fetch?language=zh-CN&keyword=" +
      encodeURIComponent(keyword),
  );
  const [selected, setSelected] = useState<number | null>(null);
  const detail = useQuery<PublishedKnowledgeArticle>(
    selected === null
      ? null
      : USER + "/knowledge/fetch?id=" + selected + "&language=zh-CN",
  );
  const groups = Object.entries(query.data ?? {});
  return (
    <div className="user-page user-knowledge">
      <form
        className="user-knowledge-search"
        onSubmit={(event) => {
          event.preventDefault();
          setSelected(null);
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
        {detail.error && <Alert>{detail.error}</Alert>}
        <QueryState
          loading={query.loading}
          error={query.error}
          retry={query.reload}
        >
          {groups.length > 0 && (
            <div className="user-documents">
              {groups.map(([group, articles]) => (
                <Panel
                  title={group || "未分类"}
                  key={group}
                  className="user-document-group"
                >
                  {articles.map((article) => (
                    <button
                      type="button"
                      className="user-document-row"
                      key={article.id}
                      onClick={() => {
                        if (selected === article.id) detail.reload();
                        else setSelected(article.id);
                      }}
                      aria-busy={selected === article.id && detail.loading}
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
              ))}
            </div>
          )}
        </QueryState>
      </div>
      {detail.data && !detail.loading && !detail.error && (
        <DocumentDrawer
          article={detail.data}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}
