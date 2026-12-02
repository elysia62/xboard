import { useId, useRef, useState } from "react";
import type { Group } from "@xboard/api-client";

export const parseNodeTags = (values: string[]) => [
  ...new Set(
    values
      .flatMap((value) => value.split(/[,，]/))
      .map((value) => value.trim())
      .filter(Boolean),
  ),
];

export function TagsField({
  label,
  placeholder,
  value,
  onChange,
  disabled,
}: {
  label: string;
  placeholder: string;
  value: string[];
  onChange: (value: string[]) => void;
  disabled: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const commit = () => {
    onChange(parseNodeTags([...value, draft]));
    setDraft("");
  };
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="server-collection-control">
        {value.map((tag) => (
          <span className="server-collection-chip" key={tag}>
            <span>{tag}</span>
            <button
              type="button"
              disabled={disabled}
              aria-label={`删除标签 ${tag}`}
              onClick={() => onChange(value.filter((item) => item !== tag))}
            >
              ×
            </button>
          </span>
        ))}
        <input
          id={id}
          name="tags"
          value={draft}
          disabled={disabled}
          maxLength={600}
          placeholder={placeholder}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={(event) => {
            if (
              !event.relatedTarget ||
              !event.currentTarget.form?.contains(event.relatedTarget)
            )
              commit();
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            } else if (event.key === "Backspace" && !draft) {
              onChange(value.slice(0, -1));
            }
          }}
        />
      </div>
    </div>
  );
}

export function NodeGroupsField({
  groups,
  value,
  onChange,
  disabled,
  onCreate,
}: {
  groups: Group[];
  value: number[];
  onChange: (value: number[]) => void;
  disabled: boolean;
  onCreate: (button: HTMLButtonElement) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const filtered = groups.filter((group) =>
    group.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  );
  const toggle = (groupId: number) => {
    onChange(
      value.includes(groupId)
        ? value.filter((item) => item !== groupId)
        : [...value, groupId],
    );
    setQuery("");
    setActive(0);
  };
  return (
    <div
      className="field server-group-picker"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <div className="server-group-heading">
        <label htmlFor={id}>权限组</label>
        <button
          type="button"
          disabled={disabled}
          onClick={(event) => onCreate(event.currentTarget)}
        >
          添加权限组
        </button>
      </div>
      <div className="server-collection-control">
        {value.map((groupId) => (
          <span className="server-collection-chip" key={groupId}>
            <span>
              {groups.find((group) => group.id === groupId)?.name ??
                `#${groupId}`}
            </span>
            <button
              type="button"
              disabled={disabled}
              aria-label={`移除权限组 ${groups.find((group) => group.id === groupId)?.name ?? groupId}`}
              onClick={() => toggle(groupId)}
            >
              ×
            </button>
          </span>
        ))}
        <input
          ref={input}
          id={id}
          role="combobox"
          autoComplete="off"
          aria-autocomplete="list"
          aria-expanded={open && !disabled}
          aria-controls={`${id}-options`}
          aria-activedescendant={
            open && filtered[active]
              ? `${id}-${filtered[active].id}`
              : undefined
          }
          disabled={disabled}
          placeholder="请选择权限组"
          value={query}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape" && open) {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setOpen(true);
              setActive((index) =>
                !open
                  ? 0
                  : Math.max(
                      0,
                      Math.min(
                        filtered.length - 1,
                        index + (event.key === "ArrowDown" ? 1 : -1),
                      ),
                    ),
              );
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (open && filtered[active]) toggle(filtered[active].id);
              setOpen(true);
            }
          }}
        />
      </div>
      {open && !disabled && (
        <div
          id={`${id}-options`}
          className="server-group-options"
          role="listbox"
          aria-label="权限组"
          aria-multiselectable="true"
        >
          {filtered.length ? (
            filtered.map((group, index) => (
              <div
                id={`${id}-${group.id}`}
                key={group.id}
                role="option"
                aria-selected={value.includes(group.id)}
                className={index === active ? "active" : ""}
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => setActive(index)}
                onClick={() => {
                  toggle(group.id);
                  input.current?.focus();
                }}
              >
                <span>{group.name}</span>
                {value.includes(group.id) && <span aria-hidden="true">✓</span>}
              </div>
            ))
          ) : (
            <p className="muted">未找到结果</p>
          )}
        </div>
      )}
    </div>
  );
}
