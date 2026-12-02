import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./TableHelp.css";

export function TableHelp({ text }: { text: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const position = () => {
      if (!trigger.current || !bubble.current) return;
      const anchor = trigger.current.getBoundingClientRect();
      const tip = bubble.current.getBoundingClientRect();
      const centered = anchor.left + anchor.width / 2 - tip.width / 2;
      const left = Math.max(8, Math.min(centered, innerWidth - tip.width - 8));
      bubble.current.style.left = left + "px";
      bubble.current.style.top = anchor.bottom + 8 + "px";
      bubble.current.style.setProperty(
        "--arrow-x",
        anchor.left + anchor.width / 2 - left + "px",
      );
    };
    position();
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
    };
  }, [open]);
  return (
    <span className="user-table-help">
      <button
        ref={trigger}
        type="button"
        aria-label={text}
        aria-describedby={open ? id : undefined}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") setOpen(true);
        }}
        onPointerLeave={(event) => {
          if (
            event.pointerType === "mouse" &&
            !event.currentTarget.matches(":focus-visible")
          )
            setOpen(false);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d="M11 18h2v-2h-2zm1-16A10 10 0 0 0 2 12a10 10 0 0 0 10 10a10 10 0 0 0 10-10A10 10 0 0 0 12 2m0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8s8 3.59 8 8s-3.59 8-8 8m0-14a4 4 0 0 0-4 4h2a2 2 0 0 1 2-2a2 2 0 0 1 2 2c0 2-3 1.75-3 5h2c0-2.25 3-2.5 3-5a4 4 0 0 0-4-4" />
        </svg>
      </button>
      {open &&
        createPortal(
          <span
            ref={bubble}
            className="user-table-help-message"
            id={id}
            role="tooltip"
          >
            {text}
          </span>,
          document.body,
        )}
    </span>
  );
}
