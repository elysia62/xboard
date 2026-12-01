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
  Badge,
  Empty,
  QueryState,
  Pager,
  Modal,
  MarkdownEditor,
  Alert,
  Field,
  Input,
  date,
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
        description="管理使用文档与常见问题，按语言和分类整理内容。"
        action={
          <Button
            disabled={busy}
            onClick={() => {
              setEdit(null);
              setError("");
            }}
          >
            创建指南
          </Button>
        }
      />
      <Panel>
        <form
          className="admin-content-filters"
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
                      标题
                    </th>
                    <th role="columnheader" scope="col">
                      分类
                    </th>
                    <th role="columnheader" scope="col">
                      语言
                    </th>
                    <th role="columnheader" scope="col">
                      状态
                    </th>
                    <th role="columnheader" scope="col">
                      更新于
                    </th>
                    <th
                      role="columnheader"
                      scope="col"
                      className="admin-actions-column"
                    >
                      操作
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {query.data.map((a) => (
                    <tr role="row" key={a.id}>
                      <td
                        role="cell"
                        data-label="标题"
                        className="admin-card-primary"
                      >
                        <strong>{a.title}</strong>
                      </td>
                      <td role="cell" data-label="分类">
                        {a.category}
                      </td>
                      <td role="cell" data-label="语言">
                        {a.language}
                      </td>
                      <td role="cell" data-label="状态">
                        <Badge tone={a.show ? "green" : "neutral"}>
                          {a.show ? "已发布" : "草稿"}
                        </Badge>
                      </td>
                      <td role="cell" data-label="更新于">
                        {date(a.updated_at, true)}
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
          title={edit ? "编辑指南" : "创建指南"}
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
                  />
                </Field>
                <Field label="分类">
                  <Input
                    name="category"
                    defaultValue={edit?.category ?? "使用入门"}
                    required
                    maxLength={60}
                  />
                </Field>
                <Field label="语言标签（如 zh-CN、en、ja）">
                  <Input
                    name="language"
                    defaultValue={edit?.language ?? "zh-CN"}
                    required
                    minLength={2}
                    maxLength={35}
                    pattern="[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*"
                  />
                </Field>
                <label className="check-row admin-content-publish">
                  <input
                    type="checkbox"
                    name="show"
                    defaultChecked={edit ? Boolean(edit.show) : true}
                  />
                  公开发布
                </label>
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
              <Field
                label="指南正文"
                hint="支持 Markdown，可切换预览查看排版。"
              >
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
                保存指南
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {drop && (
        <Modal
          title="删除指南"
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
