/** Match the admin dist's RS formatter: binary scaling with KB/MB/GB labels. */
export function adminBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.max(
    0,
    Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024))),
  );
  return `${parseFloat((value / 1024 ** index).toFixed(2))} ${units[index]}`;
}

/** Admin timestamps are Unix seconds and render in the browser's local timezone. */
export function adminDate(seconds: number, withTime = false): string {
  const value = new Date(seconds * 1000);
  if (Number.isNaN(value.getTime())) return "—";
  const pad = (number: number) => String(number).padStart(2, "0");
  const date = `${String(value.getFullYear()).padStart(4, "0")}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  return withTime
    ? `${date} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`
    : date;
}
