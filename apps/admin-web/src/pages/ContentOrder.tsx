import { useState } from "react";
import { ADMIN, api } from "@xboard/api-client";
import { Alert, Button, QueryState, messageOf, useQuery } from "@xboard/ui";

interface Entry {
  id: number;
  title: string;
  revision: number;
}

export function ContentOrder({
  kind,
  onClose,
}: {
  kind: "notice" | "knowledge";
  onClose: () => void;
}) {
  const [page, setPage] = useState(1);
  const path = ADMIN + "/" + kind + "/sort";
  const query = useQuery<Entry[]>(path + "?page=" + page);
  const [draft, setDraft] = useState<Entry[] | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const rows = draft ?? query.data ?? [];
  const move = (from: number, to: number) => {
    if (busy || from === to || from < 0 || to < 0 || to >= rows.length) return;
    const next = rows.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    setDraft(next);
  };
  const save = async () => {
    if (!draft || !query.data) return;
    const moved = draft.filter(
      (row, index) => row.id !== query.data![index]?.id,
    );
    if (!moved.length) {
      onClose();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.post(path, {
        ids: moved.map((entry) => entry.id),
        revisions: moved.map((entry) => entry.revision),
      });
      onClose();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="admin-list-toolbar">
        {kind === "knowledge" && (
          <span className="muted">拖拽知识条目进行排序，完成后点击保存</span>
        )}
        <div className="row-wrap">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button loading={busy} disabled={!draft} onClick={() => void save()}>
            保存排序
          </Button>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      <QueryState
        loading={query.loading}
        error={query.error}
        retry={query.reload}
      >
        {rows.length ? (
          <ol className="content-order-list" start={(page - 1) * 50 + 1}>
            {rows.map((entry, index) => (
              <li
                key={entry.id}
                draggable={!busy}
                onDragStart={(event) => {
                  setDragging(entry.id);
                  event.dataTransfer.setData("text/plain", String(entry.id));
                  event.dataTransfer.effectAllowed = "move";
                }}
                onDragEnd={() => setDragging(null)}
                onDragOver={(event) => {
                  if (dragging !== null) event.preventDefault();
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (dragging !== null)
                    move(
                      rows.findIndex((row) => row.id === dragging),
                      index,
                    );
                  setDragging(null);
                }}
              >
                <span className="content-order-title">{entry.title}</span>
                <div>
                  <button
                    type="button"
                    aria-label={`上移 ${entry.title}`}
                    disabled={busy || index === 0}
                    onClick={() => move(index, index - 1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    aria-label={`下移 ${entry.title}`}
                    disabled={busy || index === rows.length - 1}
                    onClick={() => move(index, index + 1)}
                  >
                    ↓
                  </button>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="muted">暂无数据</p>
        )}
        {(page > 1 || rows.length > 50) && (
          <div className="pager">
            <Button
              variant="ghost"
              disabled={busy || !!draft || page === 1}
              onClick={() => setPage(page - 1)}
            >
              上一页
            </Button>
            <Button
              variant="ghost"
              disabled={busy || !!draft || rows.length <= 50}
              onClick={() => setPage(page + 1)}
            >
              下一页
            </Button>
          </div>
        )}
      </QueryState>
    </>
  );
}
