import { Hono } from "hono";
import { z } from "zod";
import { id } from "@xboard/contracts";
import type { AppEnv } from "../env";
import { ApiError, body, db, page } from "../lib";

const orderInput = z
  .strictObject({
    ids: z.array(id).min(1).max(100),
    revisions: z
      .array(
        z
          .number()
          .int()
          .min(1)
          .max(Number.MAX_SAFE_INTEGER - 1),
      )
      .min(1)
      .max(100),
  })
  .refine(
    ({ ids, revisions }) =>
      ids.length === revisions.length && new Set(ids).size === ids.length,
    "每项必须提供唯一 ID 和对应版本",
  );

export function contentOrderRoutes(kind: "notice" | "knowledge") {
  const table = kind === "notice" ? "v2_notice" : "v2_knowledge";
  const live = kind === "notice" ? "WHERE deleted_at IS NULL" : "";
  const name = kind === "notice" ? "公告" : "知识";
  const routes = new Hono<AppEnv>();
  routes.get("/sort", async (c) =>
    c.json({
      // The extra row lets an item cross the boundary of a 50-row page.
      data: await db(c.env).all(
        `SELECT id,title,revision FROM ${table} ${live} ORDER BY sort,COALESCE(sort_tie,id) DESC,id DESC LIMIT 51 OFFSET ?`,
        [page(c)],
      ),
    }),
  );
  routes.post("/sort", async (c) => {
    const { ids, revisions } = await body(c, orderInput);
    const requested = ids.map((id, index) => [id, revisions[index]]);
    const d = db(c.env);
    // Transfer the selected records' existing sort keys, including tie breakers.
    // No other record needs a write or a revision bump, even across pages.
    const [updated] = await d.batch([
      d.statement(
        `WITH requested AS MATERIALIZED (
           SELECT CAST(key AS INTEGER) AS idx, value->>0 AS id, value->>1 AS revision FROM json_each(?)
         ), slots AS MATERIALIZED (
           SELECT item.sort,COALESCE(item.sort_tie,item.id) AS tie,
                  ROW_NUMBER() OVER (ORDER BY item.sort,COALESCE(item.sort_tie,item.id) DESC,item.id DESC)-1 AS idx
           FROM requested JOIN ${table} item ON item.id=requested.id AND item.revision=requested.revision ${live}
         )
         UPDATE ${table} SET sort=slots.sort,sort_tie=slots.tie,revision=${table}.revision+1,updated_at=unixepoch()
         FROM requested JOIN slots USING(idx)
         WHERE ${table}.id=requested.id AND (SELECT COUNT(*) FROM slots)=?`,
        [JSON.stringify(requested), ids.length],
      ),
      d.statement(
        "INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,?,'batch',? WHERE changes()>0",
        [c.get("user").id, kind + ".sort", JSON.stringify({ ids })],
      ),
    ]);
    if (!updated!.meta.changes)
      throw new ApiError(
        409,
        `${name}列表已变化，请刷新后重新排序`,
        kind + "_changed",
      );
    return c.json({ data: true });
  });
  return routes;
}
