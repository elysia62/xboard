import { contentOrderRoutes } from "./content-order";
import { Hono } from "hono";
import { z } from "zod";
import { id } from "@xboard/contracts";
import type { AppEnv } from "../env";
import { ApiError, audit, body, db, queryId } from "../lib";
import { knowledgeLanguage } from "../knowledge-language";

export const knowledgeAdminRoutes = new Hono<AppEnv>();
const articleColumns =
  "id,title,category,content,show,sort,created_at,updated_at,language,revision";
const revision = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER - 1);
const editInput = z
  .object({
    id: id.optional(),
    revision: revision.optional(),
    language: knowledgeLanguage.default("zh-CN"),
    title: z.string().trim().min(1).max(150),
    category: z.string().trim().min(1).max(60),
    content: z.string().min(1).max(50000),
    show: z.boolean(),
    sort: z.number().int().min(0).max(100000),
  })
  .strict()
  .refine((v) => v.id === undefined || v.revision !== undefined, {
    message: "更新指南必须提供 revision",
    path: ["revision"],
  });
knowledgeAdminRoutes.get("/knowledge/fetch", async (c) => {
  if (c.req.query("id") !== undefined) {
    const row = await db(c.env).first(
      `SELECT ${articleColumns} FROM v2_knowledge WHERE id=?`,
      [queryId(c)],
    );
    if (!row) throw new ApiError(404, "文章不存在");
    return c.json({ data: row });
  }
  const input = z
    .object({
      language: knowledgeLanguage.optional(),
      category: z.string().trim().max(60).optional(),
      search: z.string().trim().max(150),
    })
    .parse({
      language: c.req.query("language"),
      category: c.req.query("category"),
      search: c.req.query("search") ?? "",
    });
  const pageNumber = z.coerce
    .number()
    .int()
    .min(1)
    .max(10000)
    .default(1)
    .parse(c.req.query("page"));
  const pageSize = z.coerce
    .number()
    .int()
    .min(1)
    .max(500)
    .default(10)
    .parse(c.req.query("page_size"));
  const conditions: string[] = [];
  const filters: string[] = [];
  if (input.language !== undefined) {
    conditions.push("language=?");
    filters.push(input.language);
  }
  if (input.category !== undefined) {
    conditions.push("category=?");
    filters.push(input.category);
  }
  if (input.search) {
    conditions.push("instr(lower(title),lower(?))>0");
    filters.push(input.search);
  }
  const where =
    "FROM v2_knowledge" +
    (conditions.length ? " WHERE " + conditions.join(" AND ") : "");
  const params = [...filters, pageSize, (pageNumber - 1) * pageSize];
  const d = db(c.env);
  const [items, count] = await d.batch([
    d.statement(
      `SELECT id,title,category,show,revision ${where} ORDER BY sort,COALESCE(sort_tie,id) DESC,id DESC LIMIT ? OFFSET ?`,
      params,
    ),
    d.statement(`SELECT COUNT(*) AS total ${where}`, filters),
  ]);
  const total = (count!.results[0] as { total: number }).total;
  return c.json({ data: { items: items!.results, total } });
});
knowledgeAdminRoutes.get("/knowledge/getLanguages", async (c) => {
  const rows = await db(c.env).all<{ language: string }>(
    "SELECT DISTINCT language FROM v2_knowledge ORDER BY language",
  );
  return c.json({ data: rows.map((row) => row.language) });
});
knowledgeAdminRoutes.get("/knowledge/getCategory", async (c) => {
  const language = knowledgeLanguage.optional().parse(c.req.query("language"));
  const rows = await db(c.env).all<{ category: string }>(
    `SELECT DISTINCT category FROM v2_knowledge ${language ? "WHERE language=?" : ""} ORDER BY category LIMIT 2000`,
    language ? [language] : [],
  );
  return c.json({ data: rows.map((row) => row.category) });
});
knowledgeAdminRoutes.post("/knowledge/save", async (c) => {
  const v = await body(c, editInput),
    d = db(c.env);
  if (v.id === undefined) {
    const [created] = await d.batch([
      d.statement(
        "INSERT INTO v2_knowledge(title,category,content,show,sort,language) VALUES(?,?,?,?,?,?) RETURNING id,revision",
        [v.title, v.category, v.content, +v.show, v.sort, v.language],
      ),
      audit(c.env, c.get("user").id, "knowledge.create", v.title, {
        language: v.language,
      }),
    ]);
    return c.json({ data: created!.results[0] });
  }
  const [updated] = await d.batch([
    d.statement(
      "UPDATE v2_knowledge SET title=?,category=?,content=?,show=?,sort=?,language=?,revision=revision+1,updated_at=unixepoch() WHERE id=? AND revision=? RETURNING id,revision",
      [
        v.title,
        v.category,
        v.content,
        +v.show,
        v.sort,
        v.language,
        v.id,
        v.revision!,
      ],
    ),
    // Audit only the winning edit; both statements commit in one D1 transaction.
    d.statement(
      "INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,'knowledge.save',?,? WHERE changes()>0",
      [
        c.get("user").id,
        String(v.id),
        JSON.stringify({ revision: v.revision, language: v.language }),
      ],
    ),
  ]);
  if (!updated!.results.length)
    throw new ApiError(409, "指南已被修改或删除，请刷新后重新编辑");
  return c.json({ data: updated!.results[0] });
});
knowledgeAdminRoutes.post("/knowledge/show", async (c) => {
  const v = await body(
      c,
      z.object({ id, revision, show: z.boolean() }).strict(),
    ),
    d = db(c.env);
  const [updated] = await d.batch([
    d.statement(
      "UPDATE v2_knowledge SET show=?,revision=revision+1,updated_at=unixepoch() WHERE id=? AND revision=? RETURNING id,revision",
      [+v.show, v.id, v.revision],
    ),
    d.statement(
      "INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,'knowledge.show',?,? WHERE changes()>0",
      [
        c.get("user").id,
        String(v.id),
        JSON.stringify({ show: v.show, revision: v.revision }),
      ],
    ),
  ]);
  if (!updated!.results.length)
    throw new ApiError(409, "指南已被修改或删除，请刷新后重试");
  return c.json({ data: updated!.results[0] });
});
knowledgeAdminRoutes.post("/knowledge/drop", async (c) => {
  const v = await body(c, z.object({ id, revision }).strict()),
    d = db(c.env);
  const [deleted] = await d.batch([
    d.statement(
      "DELETE FROM v2_knowledge WHERE id=? AND revision=? RETURNING id",
      [v.id, v.revision],
    ),
    d.statement(
      "INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,'knowledge.drop',?,? WHERE changes()>0",
      [
        c.get("user").id,
        String(v.id),
        JSON.stringify({ revision: v.revision }),
      ],
    ),
  ]);
  if (!deleted!.results.length)
    throw new ApiError(409, "指南已被修改或删除，请刷新后重试");
  return c.json({ data: true });
});
knowledgeAdminRoutes.get("/knowledge/detail", async (c) => {
  const row = await db(c.env).first(
    `SELECT ${articleColumns} FROM v2_knowledge WHERE id=?`,
    [queryId(c)],
  );
  if (!row) throw new ApiError(404, "文章不存在");
  return c.json({ data: row });
});

knowledgeAdminRoutes.route("/knowledge", contentOrderRoutes("knowledge"));
