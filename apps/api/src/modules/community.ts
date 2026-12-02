import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError, db, queryId } from "../lib";
import { noticeColumns, noticeView, type NoticeRow } from "../lib/notices";

const published = "FROM v2_notice WHERE show=1 AND deleted_at IS NULL";
const noticeOrder = "ORDER BY sort,COALESCE(sort_tie,id) DESC,id DESC";
const pageSize = 5;

export const communityRoutes = new Hono<AppEnv>();
communityRoutes.get("/notice/fetch", async (c) => {
  const popup =
    z.enum(["0", "1"]).optional().parse(c.req.query("popup")) === "1";
  if (
    c.req.query("viewer_id") !== undefined &&
    queryId(c, "viewer_id") !== c.get("user").id
  )
    throw new ApiError(409, "登录账户已变化，请刷新页面", "identity_changed");
  const d = db(c.env);
  c.header("Cache-Control", "private, no-store");
  if (popup) {
    const rows = await d.all<NoticeRow>(
      `SELECT ${noticeColumns} ${published} AND popup=1 ${noticeOrder} LIMIT 50`,
    );
    return c.json({ data: rows.map(noticeView) });
  }
  const current = z.coerce
    .number()
    .int()
    .min(1)
    .max(Math.floor(Number.MAX_SAFE_INTEGER / pageSize))
    .default(1)
    .parse(c.req.query("current"));
  const [items, count] = await d.batch([
    d.statement(
      `SELECT ${noticeColumns} ${published} ${noticeOrder} LIMIT ? OFFSET ?`,
      [pageSize, (current - 1) * pageSize],
    ),
    d.statement(`SELECT COUNT(*) AS total ${published}`),
  ]);
  return c.json({
    data: (items!.results as NoticeRow[]).map(noticeView),
    total: (count!.results[0] as { total: number }).total,
  });
});
