import { useEffect, useId, useRef } from "react";
import { USER, type KnowledgeArticle } from "@xboard/api-client";
import {
  Badge,
  Button,
  Icon,
  MarkdownContent,
  QueryState,
  date,
  useQuery,
} from "@xboard/ui";

export function DocumentDrawer({
  id,
  onClose,
}: {
  id: number;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  const titleId = useId();
  const query = useQuery<KnowledgeArticle>(USER + "/knowledge/fetch?id=" + id);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  const outside = (event: React.MouseEvent<HTMLDialogElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return (
      event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom
    );
  };
  return (
    <dialog
      ref={dialog}
      className="user-document-drawer"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        backdropPress.current =
          event.target === event.currentTarget && outside(event);
      }}
      onClick={(event) => {
        if (
          backdropPress.current &&
          event.target === event.currentTarget &&
          outside(event)
        )
          onClose();
        backdropPress.current = false;
      }}
    >
      <header className="user-document-drawer-heading">
        <h2 id={titleId}>{query.data?.title ?? "使用文档"}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="关闭"
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </header>
      <div className="user-document-drawer-content">
        <QueryState
          loading={query.loading}
          error={query.error}
          retry={query.reload}
        >
          {query.data && (
            <>
              <div className="user-list-heading">
                <Badge>{query.data.category || "未分类"}</Badge>
                <time>最后更新 {date(query.data.updated_at)}</time>
              </div>
              <MarkdownContent className="section-gap">
                {query.data.content}
              </MarkdownContent>
            </>
          )}
        </QueryState>
      </div>
      <footer className="user-document-drawer-footer">
        <Button variant="secondary" onClick={onClose}>
          关闭文档
        </Button>
      </footer>
    </dialog>
  );
}
