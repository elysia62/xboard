import type { PlanRow } from "@xboard/database";
export interface CapacityUsage {
  active_count: number;
}
/** Capacity counts granted, unexpired rights, including temporarily banned users. */
export function capacityView(
  plan: Pick<PlanRow, "capacity_limit"> & CapacityUsage,
) {
  const remaining =
    plan.capacity_limit === null
      ? null
      : Math.max(0, plan.capacity_limit - plan.active_count);
  return { remaining_capacity: remaining, is_full: remaining === 0 };
}
