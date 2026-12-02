import { useEffect, useId, useRef } from "react";
import type { PublishedKnowledgeArticle } from "@xboard/api-client";
import { Icon, MarkdownContent } from "@xboard/ui";

export function DocumentDrawer({
  article,
  onClose,
}: {
  article: PublishedKnowledgeArticle;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  const titleId = useId();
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
        <h2 id={titleId}>{article.title}</h2>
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
        <MarkdownContent>{article.body}</MarkdownContent>
      </div>
    </dialog>
  );
}
