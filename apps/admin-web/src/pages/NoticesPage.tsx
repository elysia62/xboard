import { DataTablePager } from "./DataTablePager";
import { ContentOrder } from "./ContentOrder";
import { TagsField, parseNodeTags } from "./ServerCollectionFields";
import { StatusSwitch } from "./StatusSwitch";
import "./ResponsiveTable.css";
import { TableAction } from "./TableAction";
import "./ContentManagement.css";
import { useState, type FormEvent } from "react";
import { api, ADMIN, type AdminNotice } from "@xboard/api-client";
import {
  useQuery,
  PageHeader,
  Panel,
  Button,
  QueryState,
  Modal,
  MarkdownEditor,
  Alert,
  Input,
  Field,
  messageOf,
} from "@xboard/ui";

type ListEntry = Pick<
  AdminNotice,
  "id" | "title" | "tags" | "show" | "revision"
>;

export function NoticesPage() {
  const [page, setPage] = useState(1),
    [search, setSearch] = useState(""),
    [sorting, setSorting] = useState(false),
    [tags, setTags] = useState<string[]>([]),
    [pageSize, setPageSize] = useState(50),
    query = useQuery<{ items: ListEntry[]; total: number }>(
      ADMIN +
        "/notice/fetch?page_size=" +
        pageSize +
        "&page=" +
        page +
        "&search=" +
        encodeURIComponent(search.trim()),
    ),
    [edit, setEdit] = useState<AdminNotice | null | undefined>(),
    [drop, setDrop] = useState<ListEntry | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const refreshed = () => {
    query.reload();
    if (drop && query.data?.items.length === 1 && page > 1) setPage(page - 1);
  };
  const openEditor = async (id: number) => {
    setError("");
    setBusy(true);
    try {
      const item = await api.get<AdminNotice>(ADMIN + "/notice/fetch?id=" + id);
      setTags(item.tags);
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
      await api.post(ADMIN + "/notice/save", {
        ...(edit ? { id: edit.id, revision: edit.revision } : {}),
        title: String(form.get("title")),
        content: String(form.get("content")),
        show: form.get("show") === "on",
        sort: edit?.sort ?? 0,
        img_url: String(form.get("img_url")),
        tags: parseNodeTags([...tags, String(form.get("tags") ?? "")]),
        popup: form.get("popup") === "on",
      });
      refreshed();
      setEdit(undefined);
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const show = async (notice: ListEntry) => {
    setBusy(true);
    setError("");
    try {
      await api.post(ADMIN + "/notice/show", {
        id: notice.id,
        revision: notice.revision,
        show: !notice.show,
      });
      refreshed();
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!drop) return;
    setBusy(true);
    setError("");
    try {
      await api.post(ADMIN + "/notice/drop", {
        id: drop.id,
        revision: drop.revision,
      });
      refreshed();
      setDrop(null);
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader
        title="公告管理"
        description="在这里可以配置公告，包括添加、删除、编辑等操作。"
      />
      {sorting ? (
        <ContentOrder
          kind="notice"
          onClose={() => {
            setSorting(false);
            query.reload();
          }}
        />
      ) : (
        <>
          <div className="admin-list-toolbar">
            <Input
              aria-label="搜索公告标题"
              placeholder="搜索公告标题..."
              maxLength={120}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
            />
            {search && (
              <Button
                variant="ghost"
                onClick={() => {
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
                  setError("");
                  setSorting(true);
                }}
              >
                编辑排序
              </Button>
            )}
            <Button
              disabled={busy}
              onClick={() => {
                setTags([]);
                setEdit(null);
                setError("");
              }}
            >
              添加公告
            </Button>
          </div>
          {error && edit === undefined && !drop && <Alert>{error}</Alert>}
          <Panel className="admin-list-panel">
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
                        显示状态
                      </th>
                      <th role="columnheader" scope="col">
                        标题
                      </th>
                      <th role="columnheader" scope="col">
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {query.data?.items.map((notice) => (
                      <tr role="row" key={notice.id}>
                        <td role="cell" data-label="ID">
                          <div className="admin-card-value">
                            <span className="admin-id">{notice.id}</span>
                          </div>
                        </td>
                        <td role="cell" data-label="显示状态" className="">
                          <div className="admin-card-value">
                            <StatusSwitch
                              aria-label={`显示 ${notice.title}`}
                              checked={!!notice.show}
                              disabled={busy}
                              onChange={() => void show(notice)}
                            />
                          </div>
                        </td>
                        <td
                          role="cell"
                          data-label="标题"
                          className="table-main admin-card-primary"
                        >
                          <div className="admin-card-value">
                            {notice.title}
                            {notice.tags.length > 0 && (
                              <div className="tiny muted">
                                {notice.tags.join(" · ")}
                              </div>
                            )}
                          </div>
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
                              onClick={() => void openEditor(notice.id)}
                            />

                            <TableAction
                              icon="delete"
                              label="删除"
                              disabled={busy}
                              onClick={() => {
                                setDrop(notice);
                                setError("");
                              }}
                            />
                          </div>
                        </td>
                      </tr>
                    ))}
                    {!query.data?.items.length && (
                      <tr role="row" className="admin-content-empty">
                        <td role="cell" colSpan={4}>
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
          title={edit ? "编辑公告" : "添加公告"}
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
            onSubmit={(event) => {
              void save(event);
            }}
          >
            {error && <Alert>{error}</Alert>}
            <fieldset className="protocol-fields stack" disabled={busy}>
              <Field label="标题">
                <Input
                  name="title"
                  required
                  maxLength={120}
                  placeholder="请输入公告标题"
                  defaultValue={edit?.title ?? ""}
                />
              </Field>
              <Field label="公告内容">
                <MarkdownEditor
                  name="content"
                  required
                  maxLength={10000}
                  rows={12}
                  defaultValue={edit?.content ?? ""}
                />
              </Field>
              <div className="admin-content-metadata">
                <Field label="公告背景">
                  <Input
                    name="img_url"
                    type="url"
                    maxLength={2048}
                    defaultValue={edit?.img_url ?? ""}
                    placeholder="请输入公告背景图片URL"
                  />
                </Field>
                <TagsField
                  label="节点标签"
                  placeholder="输入后回车添加标签"
                  value={tags}
                  onChange={setTags}
                  disabled={busy}
                />
                <Field label="显示">
                  <StatusSwitch
                    name="show"
                    defaultChecked={edit ? !!edit.show : true}
                  />
                </Field>
                <label className="checkbox">
                  <input
                    name="popup"
                    type="checkbox"
                    defaultChecked={edit?.popup ?? false}
                  />
                  登录后弹窗提醒
                </label>
              </div>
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
          title="删除确认"
          onClose={() => {
            if (!busy) setDrop(null);
          }}
        >
          <div className="stack">
            {error && <Alert>{error}</Alert>}
            <p>
              <strong>{drop.title}</strong>
            </p>
            <p>确定要删除该条公告吗？此操作无法撤销。</p>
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
