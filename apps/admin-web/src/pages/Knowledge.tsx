import { DataTablePager } from "./DataTablePager";
import { ContentOrder } from "./ContentOrder";
import { StatusSwitch } from "./StatusSwitch";
import "./ResponsiveTable.css";
import { TableAction } from "./TableAction";
import "./ContentManagement.css";
import { useState, type FormEvent } from "react";
import { api, ADMIN, type KnowledgeArticle } from "@xboard/api-client";
import {
  useQuery,
  PageHeader,
  Panel,
  Button,
  QueryState,
  Modal,
  MarkdownEditor,
  Alert,
  Field,
  Input,
  messageOf,
} from "@xboard/ui";

const languages: Record<string, string> = {
  "en-US": "English",
  "ja-JP": "日本語",
  "ko-KR": "한국어",
  "vi-VN": "Tiếng Việt",
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
  "ru-RU": "Русский",
};

type ListEntry = Pick<
  KnowledgeArticle,
  "id" | "title" | "category" | "show" | "revision"
>;

export function KnowledgePage() {
  const [filters, setFilters] = useState({ language: "", category: "" }),
    [search, setSearch] = useState(""),
    [sorting, setSorting] = useState(false),
    [page, setPage] = useState(1),
    [pageSize, setPageSize] = useState(10),
    query = useQuery<{ items: ListEntry[]; total: number }>(
      ADMIN +
        "/knowledge/fetch?page_size=" +
        pageSize +
        "&page=" +
        page +
        "&search=" +
        encodeURIComponent(search.trim()) +
        (filters.language
          ? "&language=" + encodeURIComponent(filters.language)
          : "") +
        (filters.category
          ? "&category=" + encodeURIComponent(filters.category)
          : ""),
    ),
    languagesInUse = useQuery<string[]>(ADMIN + "/knowledge/getLanguages"),
    categories = useQuery<string[]>(
      ADMIN +
        "/knowledge/getCategory" +
        (filters.language
          ? "?language=" + encodeURIComponent(filters.language)
          : ""),
    );
  const [edit, setEdit] = useState<KnowledgeArticle | null | undefined>(),
    [drop, setDrop] = useState<ListEntry | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const openEditor = async (id: number) => {
    setError("");
    setBusy(true);
    try {
      const item = await api.get<KnowledgeArticle>(
        ADMIN + "/knowledge/fetch?id=" + id,
      );

      setEdit(item);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await api.post(ADMIN + "/knowledge/save", {
        ...(edit ? { id: edit.id, revision: edit.revision } : {}),
        language: String(form.get("language")),
        title: String(form.get("title")),
        category: String(form.get("category")),
        content: String(form.get("content")),
        sort: edit?.sort ?? 0,
        show: form.get("show") === "on",
      });
      setEdit(undefined);
      query.reload();
      categories.reload();
      languagesInUse.reload();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const show = async (article: ListEntry) => {
    setBusy(true);
    setError("");
    try {
      await api.post(ADMIN + "/knowledge/show", {
        id: article.id,
        revision: article.revision,
        show: !article.show,
      });
      query.reload();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!drop) return;
    setBusy(true);
    setError("");
    try {
      await api.post(ADMIN + "/knowledge/drop", {
        id: drop.id,
        revision: drop.revision,
      });
      setDrop(null);
      if (page > 1 && query.data?.items.length === 1) setPage(page - 1);
      query.reload();
      categories.reload();
      languagesInUse.reload();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader
        title="知识库管理"
        description="在这里可以配置知识库，包括添加、删除、编辑等操作。"
      />

      {sorting ? (
        <ContentOrder
          kind="knowledge"
          onClose={() => {
            setSorting(false);
            query.reload();
          }}
        />
      ) : (
        <>
          {error && edit === undefined && !drop && <Alert>{error}</Alert>}
          <Panel className="admin-list-panel">
            <div
              className="admin-list-toolbar"
              role="search"
              aria-label="知识库筛选"
            >
              <Input
                aria-label="搜索知识"
                placeholder="搜索知识..."
                maxLength={150}
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(1);
                }}
              />
              <select
                aria-label="筛选语言"
                value={filters.language}
                onChange={(event) => {
                  setFilters({ language: event.target.value, category: "" });
                  setPage(1);
                }}
              >
                <option value="">全部语言</option>
                {Array.from(
                  new Set([
                    ...Object.keys(languages),
                    ...(languagesInUse.data ?? []),
                  ]),
                ).map((code) => (
                  <option key={code} value={code}>
                    {languages[code] ?? code}
                  </option>
                ))}
              </select>
              <select
                aria-label="筛选分类"
                value={filters.category}
                onChange={(event) => {
                  setFilters({ ...filters, category: event.target.value });
                  setPage(1);
                }}
              >
                <option value="">全部分类</option>
                {categories.data?.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
              {(filters.language || filters.category || search) && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setFilters({ language: "", category: "" });
                    setSearch("");
                    setPage(1);
                  }}
                >
                  重置
                </Button>
              )}
              <div className="toolbar-spacer" />
              {(query.data?.items.length ?? 0) > 0 && (
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setSorting(true);
                    setError("");
                  }}
                >
                  编辑排序
                </Button>
              )}
              <Button
                disabled={busy}
                onClick={() => {
                  setEdit(null);
                  setError("");
                }}
              >
                添加知识
              </Button>
            </div>
            <QueryState
              loading={query.loading}
              error={query.error}
              retry={query.reload}
            >
              <div className="table-scroll">
                <table
                  role="table"
                  className="data-table admin-responsive-table"
                >
                  <thead role="rowgroup">
                    <tr role="row">
                      <th role="columnheader" scope="col">
                        ID
                      </th>
                      <th role="columnheader" scope="col">
                        状态
                      </th>
                      <th role="columnheader" scope="col">
                        标题
                      </th>
                      <th role="columnheader" scope="col">
                        分类
                      </th>
                      <th role="columnheader" scope="col">
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {query.data?.items.map((a) => (
                      <tr role="row" key={a.id}>
                        <td role="cell" data-label="ID">
                          <div className="admin-card-value">
                            <span className="admin-id">{a.id}</span>
                          </div>
                        </td>
                        <td
                          role="cell"
                          data-label="状态"
                          className="admin-card-grid"
                        >
                          <div className="admin-card-value">
                            <StatusSwitch
                              aria-label={`显示 ${a.title}`}
                              checked={!!a.show}
                              disabled={busy}
                              onChange={() => void show(a)}
                            />
                          </div>
                        </td>
                        <td
                          role="cell"
                          data-label="标题"
                          className="admin-card-primary"
                        >
                          <div className="admin-card-value">
                            <strong>{a.title}</strong>
                          </div>
                        </td>
                        <td
                          role="cell"
                          data-label="分类"
                          className="admin-card-grid"
                        >
                          <div className="admin-card-value">{a.category}</div>
                        </td>
                        <td
                          role="cell"
                          data-label="操作"
                          className="admin-card-actions"
                        >
                          <div className="admin-table-actions">
                            <TableAction
                              icon="edit"
                              label="编辑"
                              disabled={busy}
                              onClick={() => void openEditor(a.id)}
                            />
                            <TableAction
                              icon="delete"
                              label="删除"
                              disabled={busy}
                              onClick={() => {
                                setDrop(a);
                                setError("");
                              }}
                            />
                          </div>
                        </td>
                      </tr>
                    ))}
                    {!query.data?.items.length && (
                      <tr role="row" className="admin-content-empty">
                        <td role="cell" colSpan={5}>
                          暂无数据
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <DataTablePager
                page={page}
                selected={0}
                pageSize={pageSize}
                total={query.data?.total ?? 0}
                pageSizes={[10, 20, 30, 40, 50, 100, 500]}
                onPageChange={setPage}
                onPageSizeChange={(size) => {
                  setPageSize(size);
                  setPage(1);
                }}
              />
            </QueryState>
          </Panel>
        </>
      )}
      {edit !== undefined && (
        <Modal
          title={edit ? "编辑知识" : "添加知识"}
          wide
          onClose={() => {
            if (!busy) {
              setEdit(undefined);
              query.reload();
            }
          }}
        >
          <form
            className="admin-content-editor"
            onSubmit={(e) => {
              void save(e);
            }}
          >
            {error && <Alert>{error}</Alert>}
            <fieldset className="protocol-fields stack" disabled={busy}>
              <div className="admin-content-metadata">
                <Field label="标题">
                  <Input
                    name="title"
                    defaultValue={edit?.title}
                    required
                    maxLength={150}
                    placeholder="请输入知识标题"
                  />
                </Field>
                <Field label="分类">
                  <Input
                    name="category"
                    defaultValue={edit?.category ?? ""}
                    required
                    maxLength={60}
                    placeholder="请输入分类，分类将会自动归类"
                  />
                </Field>
                <Field label="语言">
                  <select
                    name="language"
                    defaultValue={edit?.language ?? "zh-CN"}
                    required
                  >
                    {edit?.language && !languages[edit.language] && (
                      <option value={edit.language}>{edit.language}</option>
                    )}
                    {Object.entries(languages).map(([code, name]) => (
                      <option key={code} value={code}>
                        {name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="显示">
                  <StatusSwitch
                    name="show"
                    defaultChecked={edit ? Boolean(edit.show) : true}
                  />
                </Field>
              </div>
              <Field label="内容">
                <MarkdownEditor
                  name="content"
                  rows={12}
                  defaultValue={edit?.content ?? ""}
                  required
                  maxLength={50000}
                />
              </Field>
            </fieldset>
            <div className="modal-actions">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  setEdit(undefined);
                  query.reload();
                }}
              >
                取消
              </Button>
              <Button type="submit" loading={busy}>
                提交
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {drop && (
        <Modal
          title="确认删除"
          onClose={() => {
            if (!busy) setDrop(null);
          }}
        >
          <div className="stack">
            {error && <Alert>{error}</Alert>}
            <p>
              <strong>{drop.title}</strong>
            </p>
            <p>此操作将永久删除该知识库记录，删除后无法恢复。确定要继续吗？</p>
            <div className="modal-actions">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setDrop(null)}
              >
                取消
              </Button>
              <Button
                variant="danger"
                loading={busy}
                onClick={() => {
                  void remove();
                }}
              >
                删除
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
