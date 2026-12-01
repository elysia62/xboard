import { useState } from "react";
import type { Notice } from "@xboard/contracts";
import { noticeImageUrl } from "@xboard/contracts";
import { MarkdownContent } from "./Markdown";

function NoticeImage({ src, title }: { src: string; title: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    <p className="tiny muted notice-image-error">图片暂时无法显示</p>
  ) : (
    <img
      className="notice-image"
      src={src}
      alt={title + "配图"}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

export function NoticeContent({
  notice,
  compact = false,
}: {
  notice: Pick<Notice, "title" | "content" | "img_url" | "tags">;
  compact?: boolean;
}) {
  const image =
    notice.img_url && noticeImageUrl.safeParse(notice.img_url).success
      ? notice.img_url
      : "";
  return (
    <div
      className={
        compact ? "notice-content notice-content-compact" : "notice-content"
      }
    >
      {notice.tags.length > 0 && (
        <ul className="notice-tags" aria-label="公告标签">
          {notice.tags.map((tag) => (
            <li className="badge badge-neutral" key={tag}>
              {tag}
            </li>
          ))}
        </ul>
      )}
      {image && <NoticeImage key={image} src={image} title={notice.title} />}
      <MarkdownContent>{notice.content}</MarkdownContent>
    </div>
  );
}
