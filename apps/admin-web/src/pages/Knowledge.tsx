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
  Empty,
  QueryState,
  Pager,
  Modal,
  MarkdownEditor,
  Alert,
  Field,
  Input,
  messageOf,
} from "@xboard/ui";

export function KnowledgePage() {
  const [filters, setFilters] = useState({ language: "", category: "" }),
    [draft, setDraft] = useState(filters),
    [page, setPage] = useState(1),
    query = useQuery<KnowledgeArticle[]>(
      ADMIN +
        "/knowledge/fetch?page=" +
        page +
        (filters.language
          ? "&language=" + encodeURIComponent(filters.language)
          : "") +
        (filters.category
          ? "&category=" + encodeURIComponent(filters.category)
          : ""),
    ),
    categories = useQuery<string[]>(
      ADMIN +
        "/knowledge/getCategory" +
        (filters.language
          ? "?language=" + encodeURIComponent(filters.language)
          : ""),
    );
  const [edit, setEdit] = useState<KnowledgeArticle | null | undefined>(),
    [drop, setDrop] = useState<KnowledgeArticle | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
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
        sort: Number(form.get("sort")),
        show: form.get("show") === "on",
      });
      setEdit(undefined);
      query.reload();
      categories.reload();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const show = async (article: KnowledgeArticle) => {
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
      query.reload();
      categories.reload();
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

      {error && edit === undefined && !drop && <Alert>{error}</Alert>}
      <Panel className="admin-list-panel">
        <form
          className="admin-list-toolbar"
          aria-label="知识库筛选"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setFilters({
              language: draft.language.trim(),
              category: draft.category.trim(),
            });
          }}
        >
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setEdit(null);
              setError("");
            }}
          >
            添加知识
          </Button>
          <Input
            aria-label="筛选语言"
            maxLength={35}
            value={draft.language}
            onChange={(event) =>
              setDraft({ ...draft, language: event.target.value })
            }
            placeholder="全部语言"
          />
          <Input
            aria-label="筛选分类"
            list="knowledge-categories"
            maxLength={60}
            value={draft.category}
            onChange={(event) =>
              setDraft({ ...draft, category: event.target.value })
            }
            placeholder="全部分类"
          />
          <datalist id="knowledge-categories">
            {categories.data?.map((category) => (
              <option key={category} value={category} />
            ))}
          </datalist>
          <div className="row-wrap">
            <Button type="submit" variant="secondary">
              应用筛选
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setDraft({ language: "", category: "" });
                setFilters({ language: "", category: "" });
                setPage(1);
              }}
            >
              清除筛选
            </Button>
          </div>
        </form>
        <QueryState
          loading={query.loading}
          error={query.error}
          retry={query.reload}
        >
          {query.data?.length ? (
            <div className="table-scroll">
              <table role="table" className="data-table admin-responsive-table">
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
                  {query.data.map((a) => (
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
                            onClick={() => {
                              setEdit(a);
                              setError("");
                            }}
                          />
                          <TableAction
                            icon="delete"
                            label="删除"
                            onClick={() => {
                              setDrop(a);
                              setError("");
                            }}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty
              title="暂无指南"
              description={
                filters.language || filters.category
                  ? "没有符合筛选条件的指南，可清除筛选查看全部内容。"
                  : "创建第一篇指南，为用户提供自助支持。"
              }
            />
          )}
          <Pager
            page={page}
            count={query.data?.length ?? 0}
            onChange={setPage}
          />
        </QueryState>
      </Panel>
      {edit !== undefined && (
        <Modal
          title={edit ? "编辑知识" : "添加知识"}
          wide
          onClose={() => {
            if (!busy) setEdit(undefined);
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
                    defaultValue={edit?.category ?? "使用入门"}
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
                    <option value="en-US">English</option>
                    <option value="ja-JP">日本語</option>
                    <option value="ko-KR">한국어</option>
                    <option value="vi-VN">Tiếng Việt</option>
                    <option value="zh-CN">简体中文</option>
                    <option value="zh-TW">繁體中文</option>
                    <option value="ru-RU">Русский</option>
                  </select>
                </Field>
                <Field label="显示">
                  <StatusSwitch
                    name="show"
                    defaultChecked={edit ? Boolean(edit.show) : true}
                  />
                </Field>
                <Field label="排序">
                  <Input
                    name="sort"
                    type="number"
                    min={0}
                    max={100000}
                    defaultValue={edit?.sort ?? 0}
                    required
                  />
                </Field>
              </div>
              <Field label="内容" hint="支持 Markdown，可切换预览查看排版。">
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
                onClick={() => setEdit(undefined)}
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
          title="删除知识"
          onClose={() => {
            if (!busy) setDrop(null);
          }}
        >
          <div className="stack">
            {error && <Alert>{error}</Alert>}
            <p>确认删除「{drop.title}」？删除后无法恢复。</p>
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
                确认删除
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
