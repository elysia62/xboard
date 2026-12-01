import type { ButtonHTMLAttributes } from "react";
import { Button } from "@xboard/ui";
import "./TableAction.css";

const paths = {
  edit: "m16 3 5 5-12 12-6 1 1-6Z M14 5l5 5",
  delete: "M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7",
  show: "M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  hide: "m3 3 18 18 M10.6 5.1 12 5c7 0 10 7 10 7a17 17 0 0 1-3.1 4 M6.6 6.6C3.4 8.7 2 12 2 12s3 7 10 7c1.8 0 3.4-.5 4.8-1.2 M9.9 9.9a3 3 0 0 0 4.2 4.2",
  details: "M3 3h18v18H3Z M7 14v3 M12 10v7 M17 6v11",
  key: "M14 3a7 7 0 0 0-6.5 9.5L2 18v4h4v-3h3v-3l2.5-2.5A7 7 0 1 0 14 3Z M17 7v.01",
  power: "M12 2v10 M6.4 5.4a9 9 0 1 0 11.2 0",
} as const;

export function TableAction({
  icon,
  label,
  className = "",
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  icon: keyof typeof paths;
  label: string;
}) {
  return (
    <Button
      {...props}
      variant="ghost"
      className={`admin-table-action ${icon === "delete" ? "admin-table-action-danger" : ""} ${className}`}
      aria-label={label}
      title={label}
    >
      <svg
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d={paths[icon]} />
      </svg>
    </Button>
  );
}
