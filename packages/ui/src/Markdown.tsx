import {
  lazy,
  Suspense,
  useId,
  useRef,
  useState,
  type TextareaHTMLAttributes,
} from "react";

const Renderer = lazy(() => import("./MarkdownRenderer"));

export function MarkdownContent({
  children,
  className = "",
}: {
  children: string;
  className?: string;
}) {
  return (
    <div className={`article-content markdown-content ${className}`}>
      <Suspense fallback={<div className="pre-wrap">{children}</div>}>
        <Renderer>{children}</Renderer>
      </Suspense>
    </div>
  );
}

type EditorProps = Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  "value" | "defaultValue"
> & {
  value?: string | undefined;
  defaultValue?: string | undefined;
};

export function MarkdownEditor({
  value,
  defaultValue = "",
  onChange,
  onInvalid,
  className = "",
  ...props
}: EditorProps) {
  const [draft, setDraft] = useState(defaultValue);
  const [preview, setPreview] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const text = value ?? draft;
  return (
    <div className={`markdown-editor ${className}`}>
      <div
        className="markdown-editor-toolbar"
        role="tablist"
        aria-label="正文编辑模式"
      >
        {([false, true] as const).map((isPreview) => (
          <button
            key={String(isPreview)}
            id={`${id}-${isPreview ? "preview" : "write"}-tab`}
            type="button"
            role="tab"
            aria-selected={preview === isPreview}
            aria-controls={`${id}-${isPreview ? "preview" : "write"}`}
            tabIndex={preview === isPreview ? 0 : -1}
            onClick={() => setPreview(isPreview)}
            onKeyDown={(event) => {
              if (
                !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
              )
                return;
              event.preventDefault();
              const next =
                event.key === "Home"
                  ? false
                  : event.key === "End"
                    ? true
                    : !preview;
              setPreview(next);
              document
                .getElementById(`${id}-${next ? "preview" : "write"}-tab`)
                ?.focus();
            }}
          >
            {isPreview ? "预览" : "编辑"}
          </button>
        ))}
        <span>Markdown</span>
      </div>
      <div
        id={`${id}-write`}
        role="tabpanel"
        aria-labelledby={`${id}-write-tab`}
        hidden={preview}
      >
        <textarea
          {...props}
          ref={input}
          value={text}
          onChange={(event) => {
            if (value === undefined) setDraft(event.target.value);
            onChange?.(event);
          }}
          onInvalid={(event) => {
            onInvalid?.(event);
            if (preview) {
              event.preventDefault();
              setPreview(false);
              requestAnimationFrame(() => {
                input.current?.focus();
                input.current?.reportValidity();
              });
            }
          }}
        />
      </div>
      <div
        id={`${id}-preview`}
        role="tabpanel"
        aria-labelledby={`${id}-preview-tab`}
        hidden={!preview}
        tabIndex={0}
      >
        {preview &&
          (text.trim() ? (
            <MarkdownContent>{text}</MarkdownContent>
          ) : (
            <p className="muted">暂无内容</p>
          ))}
      </div>
    </div>
  );
}
