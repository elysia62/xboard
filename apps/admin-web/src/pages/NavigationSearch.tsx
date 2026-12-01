import { useEffect, useRef, useState } from "react";
import { Icon, type NavItem } from "@xboard/ui";
import "./NavigationSearch.css";

export function NavigationSearch({
  items,
  navigate,
}: {
  items: NavItem[];
  navigate: (path: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [keyword, setKeyword] = useState("");
  const [selected, setSelected] = useState(0);
  const filtered = items.filter((item) =>
    `${item.group ?? ""} ${item.label}`
      .toLowerCase()
      .includes(keyword.trim().toLowerCase()),
  );
  const show = () => {
    setKeyword("");
    setSelected(0);
    if (!dialog.current?.open) dialog.current?.showModal();
    search.current?.focus();
  };
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        show();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);
  const choose = (path: string) => {
    dialog.current?.close();
    navigate(path);
  };
  return (
    <>
      <button
        type="button"
        className="admin-navigation-search"
        onClick={show}
        aria-label="搜索菜单和功能"
      >
        <Icon name="search" size={16} />
        <span>搜索菜单和功能...</span>
        <kbd>⌘K</kbd>
      </button>
      <dialog
        ref={dialog}
        className="admin-search-dialog"
        aria-label="搜索菜单和功能"
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            const r = event.currentTarget.getBoundingClientRect();
            if (
              event.clientX < r.left ||
              event.clientX > r.right ||
              event.clientY < r.top ||
              event.clientY > r.bottom
            )
              dialog.current?.close();
          }
        }}
      >
        <div className="admin-search-field">
          <Icon name="search" size={18} />
          <input
            ref={search}
            aria-label="搜索菜单"
            placeholder="输入菜单或功能名称..."
            value={keyword}
            onChange={(event) => {
              setKeyword(event.target.value);
              setSelected(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setSelected((value) =>
                  Math.max(
                    0,
                    Math.min(
                      filtered.length - 1,
                      value + (event.key === "ArrowDown" ? 1 : -1),
                    ),
                  ),
                );
              }
              if (event.key === "Enter" && filtered[selected]) {
                event.preventDefault();
                choose(filtered[selected].path);
              }
            }}
          />
          <button
            type="button"
            className="icon-button"
            aria-label="关闭搜索"
            onClick={() => dialog.current?.close()}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="admin-search-results">
          {filtered.length ? (
            filtered.map((item, index) => (
              <button
                type="button"
                key={item.path}
                data-selected={index === selected}
                onPointerMove={() => setSelected(index)}
                onClick={() => choose(item.path)}
              >
                <Icon name={item.icon} size={16} />
                <span>{item.label}</span>
                <small>{item.group}</small>
              </button>
            ))
          ) : (
            <p>未找到匹配的菜单</p>
          )}
        </div>
      </dialog>
    </>
  );
}
