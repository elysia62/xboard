import { useEffect, useId, useRef, type ReactNode } from "react";
import "./RowActions.css";

/** Native popovers stay above the table scroller and close on Escape/outside click. */
export function RowActions({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const anchor = useRef<DOMRect | null>(null);
  useEffect(() => {
    const close = (event: Event) => {
      if (event.target instanceof Node && popup.current?.contains(event.target))
        return;
      if (event.type === "scroll" && anchor.current && trigger.current) {
        const rect = trigger.current.getBoundingClientRect();
        // Opening a control can queue a scroll event for movement that already
        // happened before the click. Keep its freshly positioned menu open.
        if (
          Math.abs(rect.top - anchor.current.top) < 1 &&
          Math.abs(rect.left - anchor.current.left) < 1
        )
          return;
      }
      popup.current?.hidePopover();
    };
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, []);
  const position = () => {
    const button = trigger.current;
    const content = popup.current;
    if (!button || !content) return;
    const rect = button.getBoundingClientRect();
    anchor.current = rect;
    const width = content.getBoundingClientRect().width;
    content.style.left = `${Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))}px`;
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const placeBelow = below >= content.scrollHeight || below >= above;
    content.style.maxHeight = `${Math.max(40, Math.min(360, placeBelow ? below : above))}px`;
    if (placeBelow) {
      content.style.top = `${rect.bottom + 4}px`;
      content.style.bottom = "auto";
    } else {
      content.style.top = "auto";
      content.style.bottom = `${window.innerHeight - rect.top + 4}px`;
    }
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="admin-row-actions-trigger"
        aria-label={label}
        popoverTarget={id}
        onClick={(event) => {
          const content = popup.current;
          if (!content) return;
          event.preventDefault();
          if (content.matches(":popover-open")) content.hidePopover();
          else {
            content.showPopover({ source: event.currentTarget });
            position();
          }
        }}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <circle cx="5" cy="12" r="1.8" />
          <circle cx="12" cy="12" r="1.8" />
          <circle cx="19" cy="12" r="1.8" />
        </svg>
      </button>
      <div
        id={id}
        ref={popup}
        popover="auto"
        className="admin-row-actions"
        aria-label={label}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("button:not(:disabled), a"))
            popup.current?.hidePopover();
        }}
      >
        {children}
      </div>
    </>
  );
}
