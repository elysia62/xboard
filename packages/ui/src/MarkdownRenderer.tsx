import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Render Markdown as React elements; raw HTML and active URL schemes stay inert. */
export default function MarkdownRenderer({ children }: { children: string }) {
  return (
    <ReactMarkdown
      skipHtml
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ href, children }) =>
          href ? (
            <a
              href={href}
              target={href.startsWith("#") ? undefined : "_blank"}
              rel="noreferrer noopener"
            >
              {children}
            </a>
          ) : (
            <span>{children}</span>
          ),
        img: ({ src, alt, title }) => {
          // Keep image loading consistent with the site's HTTPS image policy.
          let image: URL;
          try {
            image = new URL(typeof src === "string" ? src : "");
          } catch {
            return <span>{alt}</span>;
          }
          if (image.protocol !== "https:" || image.username || image.password)
            return <span>{alt}</span>;
          return (
            <img
              src={image.href}
              alt={alt ?? ""}
              title={title}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
            />
          );
        },
        table: ({ children }) => (
          <div className="markdown-table">
            <table>{children}</table>
          </div>
        ),
      }}
    >
      {children}
    </ReactMarkdown>
  );
}
