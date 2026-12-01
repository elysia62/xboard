import { useState } from "react";
import type { Notice } from "@xboard/api-client";
import { noticeImageUrl } from "@xboard/contracts";
import { Button, Icon, Modal, NoticeContent, date } from "@xboard/ui";

function AnnouncementCard({
  notice,
  onOpen,
}: {
  notice: Notice;
  onOpen: () => void;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  const image =
    notice.img_url &&
    noticeImageUrl.safeParse(notice.img_url).success &&
    !imageFailed
      ? notice.img_url
      : "";
  return (
    <button
      type="button"
      className="user-announcement-card"
      data-image={!!image}
      onClick={onOpen}
      aria-label={"阅读公告：" + notice.title}
    >
      {image && (
        <img
          src={image}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setImageFailed(true)}
        />
      )}
      <span className="user-announcement-label">公告</span>
      <span className="user-announcement-caption">
        <strong>{notice.title}</strong>
        <time>{date(notice.created_at)}</time>
      </span>
    </button>
  );
}

export function AnnouncementCarousel({ notices }: { notices: Notice[] }) {
  const [position, setPosition] = useState(0);
  const [selected, setSelected] = useState<Notice | null>(null);
  const index = position < notices.length ? position : 0;
  const current = notices[index];
  if (!current) return null;
  return (
    <>
      <section
        className="user-announcement"
        aria-label="站点公告"
        aria-roledescription="轮播"
      >
        <AnnouncementCard
          key={current.id + ":" + current.revision}
          notice={current}
          onOpen={() => setSelected(current)}
        />
        {notices.length > 1 && (
          <div className="user-announcement-pagination">
            <Button
              variant="ghost"
              aria-label="上一条公告"
              onClick={() =>
                setPosition((index + notices.length - 1) % notices.length)
              }
            >
              <span className="user-arrow-previous">
                <Icon name="arrow" size={16} />
              </span>
            </Button>
            <span role="status" aria-live="polite">
              {index + 1} / {notices.length}
            </span>
            <Button
              variant="ghost"
              aria-label="下一条公告"
              onClick={() => setPosition((index + 1) % notices.length)}
            >
              <Icon name="arrow" size={16} />
            </Button>
          </div>
        )}
      </section>
      {selected && (
        <Modal title={selected.title} wide onClose={() => setSelected(null)}>
          <p className="tiny muted">{date(selected.created_at, true)}</p>
          <NoticeContent notice={selected} />
        </Modal>
      )}
    </>
  );
}
