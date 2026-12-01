/** The default user theme uses local YYYY-MM-DD and YYYY-MM-DD HH:mm:ss. */
export function userDate(timestamp: number, time = false): string {
  const value = new Date(timestamp * 1000);
  const pad = (number: number) => String(number).padStart(2, "0");
  const day = `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  return time
    ? `${day} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`
    : day;
}
