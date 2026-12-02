import { useEffect, useRef, useState } from "react";
import type { Notice } from "@xboard/api-client";
import { noticeImageUrl } from "@xboard/contracts";
import { Modal, MarkdownContent } from "@xboard/ui";
import { userDate } from "./user-date";
import noticeBackground from "./notice-background.svg";

// Pinned Xboard default theme: NCarousel autoplay, interval=5000,
// loop=true, effect=slide, transitionDuration=300ms, touchable=true.
const INTERVAL = 5000;
const TRANSITION = 300;

function AnnouncementCard({
  notice,
  active,
  onOpen,
}: {
  notice: Notice;
  active: boolean;
  onOpen: () => void;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  const image =
    notice.img_url &&
    noticeImageUrl.safeParse(notice.img_url).success &&
    !imageFailed
      ? notice.img_url
      : noticeBackground;
  return (
    <button
      type="button"
      className="user-announcement-card"
      tabIndex={active ? 0 : -1}
      onClick={onOpen}
      aria-label={"阅读公告：" + notice.title}
    >
      <img
        src={image}
        alt=""
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setImageFailed(true)}
      />
      <span className="user-announcement-label">公告</span>
      <span className="user-announcement-caption">
        <span className="user-announcement-title">{notice.title}</span>
        <time>{userDate(notice.created_at, true)}</time>
      </span>
    </button>
  );
}

function Carousel({ notices }: { notices: Notice[] }) {
  const count = notices.length;
  const looping = count > 1;
  const [slide, setSlide] = useState(looping ? 1 : 0);
  const [animated, setAnimated] = useState(true);
  const [hovered, setHovered] = useState(false);
  const [drag, setDrag] = useState(0);
  const [touching, setTouching] = useState(false);
  const [selected, setSelected] = useState<Notice | null>(null);
  const [visible, setVisible] = useState(
    document.visibilityState === "visible",
  );
  const touch = useRef<{ x: number; at: number; width: number } | null>(null);
  const suppressClick = useRef(false);
  const items = looping
    ? [notices[count - 1]!, ...notices, notices[0]!]
    : notices;
  const current = looping ? (slide - 1 + count) % count : 0;
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  useEffect(() => {
    if (!looping || hovered || touching || selected || !visible) return;
    const timer = setTimeout(
      () => setSlide((value) => Math.min(count + 1, value + 1)),
      INTERVAL,
    );
    return () => clearTimeout(timer);
  }, [looping, hovered, touching, selected, visible, slide, count]);
  useEffect(() => {
    if (animated) return;
    // Paint the duplicate's matching real slide before allowing another move.
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setAnimated(true));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [animated]);
  const settle = () => {
    if (slide === 0 || slide === count + 1) {
      setAnimated(false);
      setSlide(slide === 0 ? count : 1);
    }
  };
  useEffect(() => {
    if (!looping || (slide !== 0 && slide !== count + 1)) return;
    const timer = setTimeout(settle, TRANSITION + 30);
    return () => clearTimeout(timer);
  }, [slide, count, looping]);
  const endTouch = (cancelled = false) => {
    const start = touch.current;
    touch.current = null;
    if (!start) return;
    setTouching(false);
    const elapsed = Math.max(1, Date.now() - start.at);
    if (
      !cancelled &&
      (Math.abs(drag) > start.width / 2 || Math.abs(drag) / elapsed > 0.4)
    ) {
      setSlide((value) =>
        Math.max(0, Math.min(count + 1, value + (drag < 0 ? 1 : -1))),
      );
    }
    suppressClick.current = Math.abs(drag) > 8;
    setDrag(0);
  };
  return (
    <>
      <section
        className="user-announcement"
        aria-label="站点公告"
        aria-roledescription="轮播"
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") setHovered(true);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") setHovered(false);
        }}
        onPointerDown={(event) => {
          if (!looping || event.pointerType !== "touch" || !animated) return;
          touch.current = {
            x: event.clientX,
            at: Date.now(),
            width: event.currentTarget.clientWidth,
          };
          setTouching(true);
          suppressClick.current = false;
        }}
        onPointerMove={(event) => {
          const start = touch.current;
          if (start)
            setDrag(
              Math.max(
                -start.width,
                Math.min(start.width, event.clientX - start.x),
              ),
            );
        }}
        onPointerUp={() => endTouch()}
        onPointerCancel={() => endTouch(true)}
        onClickCapture={(event) => {
          if (suppressClick.current) {
            event.preventDefault();
            event.stopPropagation();
            suppressClick.current = false;
          }
        }}
      >
        <div
          className="user-announcement-slides"
          style={{
            transform: `translateX(calc(${-slide * 100}% + ${drag}px))`,
            transitionDuration: animated && !drag ? `${TRANSITION}ms` : "0ms",
          }}
          onTransitionEnd={(event) => {
            if (event.target === event.currentTarget) settle();
          }}
        >
          {items.map((notice, index) => (
            <div
              key={`${index}:${notice.id}:${notice.revision}`}
              className="user-announcement-slide"
              aria-hidden={index !== slide}
            >
              <AnnouncementCard
                notice={notice}
                active={index === slide}
                onOpen={() => setSelected(notice)}
              />
            </div>
          ))}
        </div>
        {looping && (
          <div className="user-announcement-dots" aria-label="选择公告">
            {notices.map((notice, index) => (
              <button
                key={notice.id}
                type="button"
                aria-label={`第 ${index + 1} 条公告：${notice.title}`}
                aria-current={current === index ? "true" : undefined}
                onClick={() => {
                  setAnimated(true);
                  setSlide(index + 1);
                }}
              />
            ))}
          </div>
        )}
      </section>
      {selected && (
        <Modal
          title={selected.title}
          className="user-announcement-detail"
          onClose={() => setSelected(null)}
        >
          <MarkdownContent>{selected.content}</MarkdownContent>
        </Modal>
      )}
    </>
  );
}

export function AnnouncementCarousel({ notices }: { notices: Notice[] }) {
  if (!notices.length) return null;
  return (
    <Carousel
      key={notices.map((notice) => `${notice.id}:${notice.revision}`).join(",")}
      notices={notices}
    />
  );
}
