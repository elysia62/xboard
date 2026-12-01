import { useId } from "react";
import { Button, Icon } from "@xboard/ui";

export function TableColumns({
  columns,
  hidden,
  onChange,
}: {
  columns: readonly { key: string; label: string }[];
  hidden: readonly string[];
  onChange: (hidden: string[]) => void;
}) {
  const id = useId();
  return (
    <div className="admin-columns-control">
      <Button variant="secondary" popoverTarget={id}>
        <Icon name="settings" size={14} />
        显示列
      </Button>
      <div id={id} popover="auto" className="admin-columns-popup">
        <TableColumnOptions
          columns={columns}
          hidden={hidden}
          onChange={onChange}
        />
      </div>
    </div>
  );
}

export function TableColumnOptions({
  columns,
  hidden,
  onChange,
}: {
  columns: readonly { key: string; label: string }[];
  hidden: readonly string[];
  onChange: (hidden: string[]) => void;
}) {
  return (
    <div className="admin-column-options">
      <strong>切换显示列</strong>
      {columns.map((column) => (
        <label key={column.key} className="checkbox">
          <input
            type="checkbox"
            checked={!hidden.includes(column.key)}
            onChange={(event) =>
              onChange(
                event.target.checked
                  ? hidden.filter((key) => key !== column.key)
                  : [...hidden, column.key],
              )
            }
          />
          {column.label}
        </label>
      ))}
    </div>
  );
}

export function SortHeading({
  label,
  column,
  sort,
  direction,
  onChange,
}: {
  label: string;
  column: string;
  sort: string;
  direction: "asc" | "desc";
  onChange: (column: string, direction: "asc" | "desc") => void;
}) {
  return (
    <button
      type="button"
      className="admin-sort-heading"
      onClick={() =>
        onChange(
          column,
          sort === column && direction === "asc" ? "desc" : "asc",
        )
      }
    >
      {label}
      <span aria-hidden="true">
        {sort === column ? (direction === "asc" ? "↑" : "↓") : "↕"}
      </span>
    </button>
  );
}
