import { Hono } from "hono";
import { z } from "zod";
import { id, noticeImageUrl, noticeTags } from "@xboard/contracts";
import type { AppEnv, Env } from "../env";
import { ApiError, audit, body, db, page, queryId } from "../lib";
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
  return c.json({
    data: (
      await db(c.env).all<NoticeRow>(
        `SELECT ${columns} FROM v2_notice WHERE deleted_at IS NULL ORDER BY sort,id DESC LIMIT 50 OFFSET ?`,
        [page(c)],
      )
    ).map(noticeView),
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
noticeAdminRoutes.post("/notice/sort", async (c) => {
  const value = await body(
    c,
    z
      .strictObject({
        ids: z.array(id).min(1).max(100),
        revisions: z.array(revision).min(1).max(100),
      })
      .refine(
        (v) =>
          v.ids.length === v.revisions.length &&
          new Set(v.ids).size === v.ids.length,
        "每个公告必须提供唯一 ID 与对应 revision",
      ),
  );
  const rows = value.ids.map((id, index) => ({
      id,
      revision: value.revisions[index],
      sort: index + 1,
    })),
    d = db(c.env);
  const [updated] = await d.batch([
    d.statement(
      `WITH expected AS MATERIALIZED (SELECT json_extract(value,'$.id') AS id,json_extract(value,'$.revision') AS revision,json_extract(value,'$.sort') AS sort FROM json_each(?)),
      valid AS MATERIALIZED (SELECT COUNT(*) AS n FROM expected e JOIN v2_notice n ON n.id=e.id AND n.revision=e.revision AND n.deleted_at IS NULL)
      UPDATE v2_notice SET sort=(SELECT sort FROM expected WHERE expected.id=v2_notice.id),revision=revision+1,updated_at=unixepoch()
      WHERE id IN(SELECT id FROM expected) AND (SELECT n FROM valid)=? RETURNING id,revision`,
      [JSON.stringify(rows), rows.length],
    ),
    d.statement(
      "INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,'notice.sort','batch',? WHERE changes()>0",
      [c.get("user").id, JSON.stringify({ ids: value.ids })],
    ),
  ]);
  if (!updated!.results.length)
    throw new ApiError(
      409,
      "公告列表已变化，请刷新后重新排序",
      "notice_changed",
    );
  return c.json({ data: true });
});
