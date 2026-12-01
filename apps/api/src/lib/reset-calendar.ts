import type { ResetPolicy } from "@xboard/database";

export interface ResetSchedule {
  next_reset_at: number;
  reset_day: number | null;
  reset_month: number | null;
  reset_policy: ResetPolicy;
}

/** Constant-time catch-up. Never replace the original 31st / February 29 anchor. */
export function nextScheduledReset(
  schedule: ResetSchedule,
  time: number,
): number {
  const previous = new Date(schedule.next_reset_at * 1000);
  const after = new Date(Math.max(schedule.next_reset_at, time) * 1000);
  const y = after.getUTCFullYear(),
    m = after.getUTCMonth();
  const day = schedule.reset_day ?? previous.getUTCDate();
  const month = (schedule.reset_month ?? previous.getUTCMonth() + 1) - 1;
  const boundary = (year: number, mon: number) =>
    Math.floor(
      Date.UTC(
        year,
        mon,
        Math.min(day, new Date(Date.UTC(year, mon + 1, 0)).getUTCDate()),
        previous.getUTCHours(),
        previous.getUTCMinutes(),
        previous.getUTCSeconds(),
      ) / 1000,
    );
  let result: number;
  switch (schedule.reset_policy) {
    case "first_day_month":
      result = Date.UTC(y, m + 1, 1) / 1000;
      break;
    case "first_day_year":
      result = Date.UTC(y + 1, 0, 1) / 1000;
      break;
    case "monthly": {
      const candidate = boundary(y, m);
      result =
        candidate > after.getTime() / 1000 ? candidate : boundary(y, m + 1);
      break;
    }
    case "yearly": {
      const candidate = boundary(y, month);
      result =
        candidate > after.getTime() / 1000 ? candidate : boundary(y + 1, month);
      break;
    }
    case "never":
      throw new Error("invalid_reset_schedule");
  }
  if (
    !Number.isSafeInteger(result) ||
    result <= time ||
    result <= schedule.next_reset_at
  )
    throw new Error("invalid_reset_schedule");
  return result;
}
