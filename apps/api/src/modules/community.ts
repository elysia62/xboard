import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError, db, page, queryId } from "../lib";
import { noticeColumns, noticeView, type NoticeRow } from "../lib/notices";

export const communityRoutes = new Hono<AppEnv>();
communityRoutes.get("/notice/fetch", async (c) => {
  const popup =
    z.enum(["0", "1"]).optional().parse(c.req.query("popup")) === "1";
  if (
    c.req.query("viewer_id") !== undefined &&
    queryId(c, "viewer_id") !== c.get("user").id
  )
    throw new ApiError(409, "登录账户已变化，请刷新页面", "identity_changed");
  const rows = await db(c.env).all<NoticeRow>(
    `SELECT ${noticeColumns} FROM v2_notice WHERE show=1 AND deleted_at IS NULL ${popup ? "AND popup=1" : ""} ORDER BY sort,COALESCE(sort_tie,id) DESC,id DESC LIMIT 50 OFFSET ?`,
    [popup ? 0 : page(c)],
  );
  c.header("Cache-Control", "private, no-store");
  return c.json({ data: rows.map(noticeView) });
});
