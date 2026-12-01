import {
  Children,
  cloneElement,
  isValidElement,
  type FormHTMLAttributes,
  type ReactElement,
  type ReactNode,
} from "react";
import { Modal } from "@xboard/ui";
import "./EditorDialog.css";

export function EditorDialog({
  title,
  description,
  onClose,
  compact = false,
  children,
}: {
  title: string;
  description?: string;
  onClose: () => void;
  compact?: boolean;
  children: ReactElement<FormHTMLAttributes<HTMLFormElement>>;
}) {
  const content: ReactNode[] = [],
    footer: ReactNode[] = [];
  for (const child of Children.toArray(children.props.children)) {
    if (
      isValidElement<{ className?: string }>(child) &&
      child.props.className?.split(" ").includes("modal-actions")
    )
      footer.push(child);
    else content.push(child);
  }
  return (
    <Modal title={title} onClose={onClose}>
      {cloneElement(
        children,
        {
          className: `admin-editor-dialog ${compact ? "admin-editor-compact" : ""}`,
        },
        <>
          {description && (
            <p className="admin-editor-description">{description}</p>
          )}
          <div className="admin-editor-body">{content}</div>
          {footer}
        </>,
      )}
    </Modal>
  );
}
