import { contentOrderRoutes } from "./content-order";
import { Hono } from "hono";
import { z } from "zod";
import { id, noticeImageUrl, noticeTags } from "@xboard/contracts";
import type { AppEnv, Env } from "../env";
import { ApiError, audit, body, db, queryId } from "../lib";
import {
  noticeColumns as columns,
  noticeView,
  type NoticeRow,
} from "../lib/notices";

const revision = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER - 1);
const target = z.strictObject({ id, revision });
const edit = z
  .strictObject({
    id: id.optional(),
    revision: revision.optional(),
    title: z.string().trim().min(1).max(120),
    content: z.string().min(1).max(10000),
    show: z.boolean().default(true),
    sort: z.number().int().min(0).max(100000).default(0),
    img_url: noticeImageUrl
      .nullable()
      .transform((value) => value ?? "")
      .optional(),
    tags: noticeTags
      .nullable()
      .transform((value) => value ?? [])
      .optional(),
    popup: z.boolean().optional(),
  })
  .refine((value) => value.id === undefined || value.revision !== undefined, {
    path: ["revision"],
    message: "更新公告必须提供 revision",
  });
async function failedMutation(env: Env, noticeId: number): Promise<never> {
  const exists = await db(env).first(
    "SELECT id FROM v2_notice WHERE id=? AND deleted_at IS NULL",
    [noticeId],
  );
  if (!exists) throw new ApiError(404, "公告不存在或已删除");
  throw new ApiError(
    409,
    "公告已被修改，请刷新列表后重新操作",
    "notice_changed",
  );
}
export const noticeAdminRoutes = new Hono<AppEnv>();
noticeAdminRoutes.get("/notice/fetch", async (c) => {
  if (c.req.query("id") !== undefined) {
    const result = await db(c.env).first<NoticeRow>(
      `SELECT ${columns} FROM v2_notice WHERE id=? AND deleted_at IS NULL`,
      [queryId(c)],
    );
    if (!result) throw new ApiError(404, "公告不存在或已删除");
    return c.json({ data: noticeView(result) });
  }
  const search = z
    .string()
    .trim()
    .max(120)
    .parse(c.req.query("search") ?? "");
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
    .default(50)
    .parse(c.req.query("page_size"));
  const where =
    "FROM v2_notice WHERE deleted_at IS NULL" +
    (search ? " AND instr(lower(title),lower(?))>0" : "");
  const filters = search ? [search] : [];
  const d = db(c.env);
  const [items, count] = await d.batch([
    d.statement(
      `SELECT id,title,sort,tags,show,revision ${where} ORDER BY sort,COALESCE(sort_tie,id) DESC,id DESC LIMIT ? OFFSET ?`,
      [...filters, pageSize, (pageNumber - 1) * pageSize],
    ),
    d.statement(`SELECT COUNT(*) AS total ${where}`, filters),
  ]);
  const entries = items!.results as Pick<
    NoticeRow,
    "id" | "title" | "sort" | "tags" | "show" | "revision"
  >[];
  const total = (count!.results[0] as { total: number }).total;
  return c.json({
    data: {
      items: entries.map((row) => ({
        ...row,
        tags: noticeTags.parse(JSON.parse(row.tags)),
      })),
      total,
    },
  });
});
noticeAdminRoutes.post("/notice/save", async (c) => {
  const value = await body(c, edit),
    d = db(c.env);
  if (value.id === undefined) {
    const [created] = await d.batch([
      d.statement(
        "INSERT INTO v2_notice(title,content,show,sort,img_url,tags,popup,updated_at) VALUES(?,?,?,?,?,?,?,unixepoch()) RETURNING id,revision",
        [
          value.title,
          value.content,
          +value.show,
          value.sort,
          value.img_url ?? "",
          JSON.stringify(value.tags ?? []),
          +(value.popup ?? false),
        ],
      ),
      audit(c.env, c.get("user").id, "notice.create", value.title),
    ]);
    return c.json({ data: created!.results[0] });
  }
  const [updated] = await d.batch([
    d.statement(
      "UPDATE v2_notice SET title=?,content=?,show=?,sort=?,img_url=COALESCE(?,img_url),tags=COALESCE(?,tags),popup=COALESCE(?,popup),revision=revision+1,updated_at=unixepoch() WHERE id=? AND revision=? AND deleted_at IS NULL RETURNING id,revision",
      [
        value.title,
        value.content,
        +value.show,
        value.sort,
        value.img_url ?? null,
        value.tags === undefined ? null : JSON.stringify(value.tags),
        value.popup === undefined ? null : +value.popup,
        value.id,
        value.revision!,
      ],
    ),
    d.statement(
      "INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,'notice.save',?,? WHERE changes()>0",
      [
        c.get("user").id,
        String(value.id),
        JSON.stringify({ revision: value.revision }),
      ],
    ),
  ]);
  if (!updated!.results.length) return failedMutation(c.env, value.id);
  return c.json({ data: updated!.results[0] });
});
noticeAdminRoutes.post("/notice/show", async (c) => {
  // Explicit desired state makes retries safe; old revisions cannot toggle twice.
  const value = await body(c, target.extend({ show: z.boolean() })),
    d = db(c.env);
  const [updated] = await d.batch([
    d.statement(
      "UPDATE v2_notice SET show=?,revision=revision+1,updated_at=unixepoch() WHERE id=? AND revision=? AND deleted_at IS NULL RETURNING id,revision",
      [+value.show, value.id, value.revision],
    ),
    d.statement(
      "INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,'notice.show',?,? WHERE changes()>0",
      [
        c.get("user").id,
        String(value.id),
        JSON.stringify({ revision: value.revision, show: value.show }),
      ],
    ),
  ]);
  if (!updated!.results.length) return failedMutation(c.env, value.id);
  return c.json({ data: updated!.results[0] });
});
noticeAdminRoutes.post("/notice/drop", async (c) => {
  const value = await body(c, target),
    d = db(c.env);
  const [deleted] = await d.batch([
    d.statement(
      "UPDATE v2_notice SET deleted_at=unixepoch(),show=0,revision=revision+1,updated_at=unixepoch() WHERE id=? AND revision=? AND deleted_at IS NULL RETURNING id",
      [value.id, value.revision],
    ),
    d.statement(
      "INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,'notice.drop',?,? WHERE changes()>0",
      [
        c.get("user").id,
        String(value.id),
        JSON.stringify({ revision: value.revision }),
      ],
    ),
  ]);
  if (!deleted!.results.length) return failedMutation(c.env, value.id);
  return c.json({ data: true });
});
noticeAdminRoutes.route("/notice", contentOrderRoutes("notice"));
