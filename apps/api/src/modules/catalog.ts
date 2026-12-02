import { Hono } from "hono";
import { userTelegramConfig } from "./telegram";
import { siteBrandingInput } from "@xboard/contracts";
import type { PlanRow, UserRow } from "@xboard/database";
import type { AppEnv, Env } from "../env";
import { ApiError, db, settings } from "../lib";
import { publicRegistration } from "./registration";
import { capacityView, type CapacityUsage } from "./capacity";

const planFields =
  "p.id,p.name,p.content,p.tags,p.group_id,p.transfer_enable,p.speed_limit,p.device_limit,p.reset_policy,p.renew,p.capacity_limit,p.sort,c.active_count";
export async function plans(
  env: Env,
  {
    admin = false,
    offset = null,
    user,
    planId,
    search = "",
  }: {
    admin?: boolean;
    offset?: number | null;
    user?: UserRow;
    planId?: number;
    search?: string;
  },
) {
  if (!admin && !user?.plan_id) return [];
  const rows = await db(env).all<PlanRow & CapacityUsage>(
    `SELECT ${planFields}${admin ? ",(SELECT count(*) FROM v2_user u WHERE u.plan_id=p.id AND u.archived_at IS NULL) AS users_count" : ""} FROM v2_plan p JOIN plan_capacity_usage c ON c.plan_id=p.id WHERE ${admin ? "1=1" : "p.id=?"}${planId === undefined ? "" : " AND p.id=?"} ${search ? "AND instr(lower(p.name),lower(?))>0" : ""} ORDER BY p.sort,p.id LIMIT ? OFFSET ?`,
    [
      ...(!admin ? [user!.plan_id] : []),
      ...(planId === undefined ? [] : [planId]),
      ...(search ? [search] : []),
      offset === null ? 2001 : 50,
      offset ?? 0,
    ],
  );
  if (rows.length > 2000)
    throw new ApiError(413, "套餐超过目录上限，请使用分页查询");
  return rows.map(({ reset_policy, ...p }) => ({
    ...p,
    tags: JSON.parse(p.tags) as string[],
    ...capacityView(p),
    reset_traffic_method: reset_policy,
    ...(user ? { current_plan: user.plan_id === p.id } : {}),
  }));
}
export const catalogRoutes = new Hono<AppEnv>();
catalogRoutes.get("/plan/fetch", async (c) => {
  const rawId = c.req.query("id"),
    user = c.get("user");
  if (
    rawId !== undefined &&
    (!/^[1-9][0-9]{0,9}$/.test(rawId) || Number(rawId) > 2147483647)
  )
    throw new ApiError(422, "套餐编号无效");
  if (rawId !== undefined && (!user?.plan_id || String(user.plan_id) !== rawId))
    throw new ApiError(404, "套餐不存在或未分配给当前用户");
  const assigned = await plans(c.env, {
    user,
    ...(rawId === undefined ? {} : { planId: Number(rawId) }),
  });
  if (rawId !== undefined && !assigned[0])
    throw new ApiError(404, "当前套餐不存在");
  return c.json({ data: rawId === undefined ? assigned : assigned[0] });
});
catalogRoutes.get("/comm/config", async (c) => {
  const values = await settings(c.env);
  return c.json({
    data: {
      site_name: values["site_name"] ?? "Xboard Edge",
      ...siteBrandingInput.parse(values),
      ...(c.get("user") ? await userTelegramConfig(c.env) : {}),
      ...(await publicRegistration(c.env)),
    },
  });
});
