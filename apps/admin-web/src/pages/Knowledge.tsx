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
        eyebrow="HELP STARTS HERE"
        title="知识库管理"
        description="整理客户端使用指南与常见问题。按语言整理指南，正文以纯文本安全展示。"
        action={
          <Button
            onClick={() => {
              setEdit(null);
              setError("");
            }}
          >
            创建指南
          </Button>
        }
      />
      <Panel className="section-gap">
        <form
          className="form-grid"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setFilters({
              language: draft.language.trim(),
              category: draft.category.trim(),
            });
          }}
        >
          <Field label="筛选语言" hint="留空为全部语言；例如 zh-CN、en-US。">
            <Input
              aria-label="筛选语言"
              maxLength={35}
              value={draft.language}
              onChange={(event) =>
                setDraft({ ...draft, language: event.target.value })
              }
              placeholder="全部语言"
            />
          </Field>
          <Field label="筛选分类">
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
          </Field>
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
      </Panel>
      <Panel>
        <QueryState
          loading={query.loading}
          error={query.error}
          retry={query.reload}
        >
          {query.data?.length ? (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>标题</th>
                    <th>分类</th>
                    <th>语言</th>
                    <th>状态</th>
                    <th>更新于</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {query.data.map((a) => (
                    <tr key={a.id}>
                      <td>
                        <strong>{a.title}</strong>
                      </td>
                      <td>{a.category}</td>
                      <td>{a.language}</td>
                      <td>
                        <Badge tone={a.show ? "green" : "neutral"}>
                          {a.show ? "已发布" : "草稿"}
                        </Badge>
                      </td>
                      <td>{date(a.updated_at, true)}</td>
                      <td>
                        <div className="table-actions">
                          <Button
                            variant="ghost"
                            onClick={() => {
                              setEdit(a);
                              setError("");
                            }}
                          >
                            编辑
                          </Button>
                          <Button
                            variant="ghost"
                            onClick={() => {
                              setDrop(a);
                              setError("");
                            }}
                          >
                            删除
                          </Button>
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
          onClose={() => {
            if (!busy) setEdit(undefined);
          }}
        >
          <form
            className="stack"
            onSubmit={(e) => {
              void save(e);
            }}
          >
            {error && <Alert>{error}</Alert>}
            <Field label="标题">
              <Input
                name="title"
                defaultValue={edit?.title}
                required
                maxLength={150}
              />
            </Field>
            <div className="grid-2">
              <Field label="分类">
                <Input
                  name="category"
                  defaultValue={edit?.category ?? "使用入门"}
                  required
                  maxLength={60}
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
            <Field label="指南正文">
              <textarea
                name="content"
                rows={12}
                defaultValue={edit?.content}
                required
                maxLength={50000}
              />
            </Field>
            <label className="check-row">
              <input
                type="checkbox"
                name="show"
                defaultChecked={edit ? Boolean(edit.show) : true}
              />
              公开发布
            </label>
            <Button type="submit" loading={busy}>
              保存指南
            </Button>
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
        </Modal>
      )}
    </>
  );
}
