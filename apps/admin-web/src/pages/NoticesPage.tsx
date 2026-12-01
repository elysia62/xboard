import { useState, type FormEvent } from "react";
import { api, ADMIN, type AdminNotice } from "@xboard/api-client";
import {
  useQuery,
  PageHeader,
  Panel,
  Button,
  Badge,
  QueryState,
  Empty,
  Pager,
  Modal,
  Alert,
  Input,
  Field,
  date,
  messageOf,
} from "@xboard/ui";
import { MailCampaigns } from "./MailCampaigns";

export function NoticesPage() {
  const [page, setPage] = useState(1),
    query = useQuery<AdminNotice[]>(ADMIN + "/notice/fetch?page=" + page),
    [edit, setEdit] = useState<AdminNotice | null | undefined>(),
    [drop, setDrop] = useState<AdminNotice | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const refreshed = () => {
    query.reload();
    if (drop && query.data?.length === 1 && page > 1) setPage(page - 1);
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
        sort: Number(form.get("sort")),
        img_url: String(form.get("img_url")),
        tags: String(form.get("tags"))
          .split(/[,，\n]/)
          .map((value) => value.trim())
          .filter(Boolean),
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
  const show = async (notice: AdminNotice) => {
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
        eyebrow="KEEP EVERYONE IN THE LOOP"
        title="公告管理"
        description="发布服务通知，调整显示顺序，管理已发布和隐藏的公告。"
        action={
          <div className="row-wrap">
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setError("");
                query.reload();
              }}
            >
              刷新公告
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                setEdit(null);
                setError("");
              }}
            >
              发布公告
            </Button>
          </div>
        }
      />
      {error && edit === undefined && !drop && <Alert>{error}</Alert>}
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
                    <th>排序</th>
                    <th>状态</th>
                    <th>发布时间</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {query.data.map((notice) => (
                    <tr key={notice.id}>
                      <td className="table-main">
                        {notice.title}
                        {notice.tags.length > 0 && (
                          <div className="tiny muted">
                            {notice.tags.join(" · ")}
                          </div>
                        )}
                      </td>
                      <td>{notice.sort}</td>
                      <td>
                        <Badge tone={notice.show ? "green" : "neutral"}>
                          {notice.show ? "已发布" : "已隐藏"}
                        </Badge>
                        {notice.popup && (
                          <span className="tiny muted"> · 弹窗</span>
                        )}
                      </td>
                      <td>{date(notice.created_at, true)}</td>
                      <td>
                        <div className="table-actions">
                          <Button
                            variant="secondary"
                            disabled={busy}
                            onClick={() => {
                              setEdit(notice);
                              setError("");
                            }}
                          >
                            编辑
                          </Button>
                          <Button
                            variant="ghost"
                            disabled={busy}
                            onClick={() => {
                              void show(notice);
                            }}
                          >
                            {notice.show ? "隐藏" : "显示"}
                          </Button>
                          <Button
                            variant="danger"
                            disabled={busy}
                            onClick={() => {
                              setDrop(notice);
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
              title="还没有公告"
              description="发布第一条公告，向用户介绍你的服务。"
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
          title={edit ? "编辑公告" : "发布公告"}
          wide
          onClose={() => {
            if (!busy) setEdit(undefined);
          }}
        >
          <form
            className="stack"
            onSubmit={(event) => {
              void save(event);
            }}
          >
            {error && <Alert>{error}</Alert>}
            <fieldset className="protocol-fields stack" disabled={busy}>
              <Field label="公告标题">
                <Input
                  name="title"
                  required
                  maxLength={120}
                  defaultValue={edit?.title ?? ""}
                />
              </Field>
              <Field label="公告正文" hint="正文按纯文本展示，支持换行。">
                <textarea
                  name="content"
                  required
                  maxLength={10000}
                  style={{ minHeight: 240 }}
                  defaultValue={edit?.content ?? ""}
                />
              </Field>
              <Field
                label="公告排序"
                hint="数字越小越靠前；相同排序按发布时间倒序。"
              >
                <Input
                  name="sort"
                  type="number"
                  required
                  min={0}
                  max={100000}
                  step={1}
                  defaultValue={edit?.sort ?? 0}
                />
              </Field>
              <Field
                label="公告图片地址"
                hint="可留空。只接受 HTTPS 图片地址，用户浏览器直接加载，图片加载失败时仍显示正文。"
              >
                <Input
                  name="img_url"
                  type="url"
                  maxLength={2048}
                  defaultValue={edit?.img_url ?? ""}
                  placeholder="https://images.example.com/notice.png"
                />
              </Field>
              <Field
                label="公告标签"
                hint="使用逗号或换行分隔，最多 10 个，每个最多 32 字；重复标签会合并。"
              >
                <textarea
                  name="tags"
                  rows={2}
                  maxLength={330}
                  defaultValue={edit?.tags.join(", ") ?? ""}
                />
              </Field>
              <label className="checkbox">
                <input
                  name="show"
                  type="checkbox"
                  defaultChecked={edit ? !!edit.show : true}
                />
                在用户前台显示
              </label>
              <label className="checkbox">
                <input
                  name="popup"
                  type="checkbox"
                  defaultChecked={edit?.popup ?? false}
                />
                登录后弹窗提醒
              </label>
              <p className="tiny muted">
                仅已发布公告会弹窗。同一用户关闭后不再提示当前版本；编辑公告后会再次提醒。
              </p>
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
                保存公告
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {drop && (
        <Modal
          title="删除公告"
          onClose={() => {
            if (!busy) setDrop(null);
          }}
        >
          <div className="stack">
            {error && <Alert>{error}</Alert>}
            <p>删除「{drop.title}」后，公告将从管理列表和用户前台移除。</p>
            <p className="tiny muted">
              已创建的邮件任务保留自己的内容；删除公告不会撤回邮件。
            </p>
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
      <MailCampaigns />
    </>
  );
}
