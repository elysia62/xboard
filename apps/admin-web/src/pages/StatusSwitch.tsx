import type { InputHTMLAttributes } from "react";

export function StatusSwitch(
  props: Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "role">,
) {
  return (
    <input
      {...props}
      type="checkbox"
      role="switch"
      className="admin-status-switch"
    />
  );
}
