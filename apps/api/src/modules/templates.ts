import { Hono } from "hono";
import { z } from "zod";
import {
  id,
  nativeSubscriptionTemplateInput,
  templateRevision,
  type ActiveSubscriptionTemplates,
  type SubscriptionTemplate,
} from "@xboard/contracts";
import { normalize_subscription_template } from "@xboard/wasm/worker";
import type { AppEnv, Env } from "../env";
import { ApiError, audit, body, db, page, queryId } from "../lib";

type TemplateRow = Omit<SubscriptionTemplate, "content"> & { content: string };
const decode = (row: TemplateRow): SubscriptionTemplate => ({
  ...row,
  content: JSON.parse(row.content) as SubscriptionTemplate["content"],
});
export async function activeTemplates(
  env: Env,
): Promise<ActiveSubscriptionTemplates> {
  // The revision and active rows are read in a single D1 statement. Never trust an old KV pointer.
  const rows = await db(env).all<TemplateRow & { global_revision: number }>(
    "SELECT t.*,r.value AS global_revision FROM revisions r LEFT JOIN v2_subscribe_templates t ON t.enabled=1 WHERE r.key='subscription_templates' ORDER BY t.format",
  );
  return {
    revision: rows[0]?.global_revision ?? 0,
    templates: rows
      .filter((r) => r.id !== null)
      .map((row) => ({
        id: row.id,
        name: row.name,
        format: row.format,
        content: JSON.parse(row.content) as SubscriptionTemplate["content"],
        revision: row.revision,
      })),
  };
}
function validate(
  input: z.infer<typeof nativeSubscriptionTemplateInput>,
): string {
  try {
    return normalize_subscription_template(
      input.format,
      "source" in input ? input.syntax : "json",
      "source" in input ? input.source : JSON.stringify(input.content),
    );
  } catch (e) {
    throw new ApiError(
      422,
      e instanceof Error ? e.message : "订阅模板无效",
      "invalid_subscription_template",
    );
  }
}
const mutation = z.object({ id, revision: templateRevision }).strict();
export const templateAdminRoutes = new Hono<AppEnv>();
templateAdminRoutes.get("/subscribe/template/fetch", async (c) => {
  if (c.req.query("id") !== undefined) {
    const row = await db(c.env).first<TemplateRow>(
      "SELECT * FROM v2_subscribe_templates WHERE id=?",
      [queryId(c)],
    );
    if (!row) throw new ApiError(404, "模板不存在");
    return c.json({ data: decode(row) });
  }
  const rows = await db(c.env).all<TemplateRow>(
    "SELECT * FROM v2_subscribe_templates ORDER BY format,enabled DESC,id DESC LIMIT 50 OFFSET ?",
    [page(c)],
  );
  return c.json({ data: rows.map(decode) });
});
templateAdminRoutes.post("/subscribe/template/validate", async (c) => {
  const v = await body(c, nativeSubscriptionTemplateInput);
  const content = validate(v);
  return c.json({
    data: {
      valid: true,
      content: JSON.parse(content) as SubscriptionTemplate["content"],
    },
  });
});
templateAdminRoutes.post("/subscribe/template/save", async (c) => {
  const v = await body(c, nativeSubscriptionTemplateInput),
    content = validate(v),
    d = db(c.env);
  try {
    if (v.id === undefined) {
      const [created] = await d.batch([
        d.statement(
          "INSERT INTO v2_subscribe_templates(name,format,content) VALUES(?,?,?) RETURNING *",
          [v.name, v.format, content],
        ),
        audit(c.env, c.get("user").id, "subscribe.template.create", v.name, {
          format: v.format,
        }),
      ]);
      return c.json({
        data: decode(created!.results[0] as unknown as TemplateRow),
      });
    }
    const [updated] = await d.batch([
      d.statement(
        "UPDATE v2_subscribe_templates SET name=?,content=?,revision=revision+1,updated_at=unixepoch() WHERE id=? AND revision=? AND format=? RETURNING *",
        [v.name, content, v.id, v.revision!, v.format],
      ),
      d.statement(
        "INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,'subscribe.template.save',?,? WHERE changes()>0",
        [
          c.get("user").id,
          String(v.id),
          JSON.stringify({ revision: v.revision, format: v.format }),
        ],
      ),
    ]);
    if (!updated!.results.length)
      throw new ApiError(
        409,
        "模板已被修改或删除；格式不可修改，请刷新或新建模板",
      );
    return c.json({
      data: decode(updated!.results[0] as unknown as TemplateRow),
    });
  } catch (e) {
    if (
      e instanceof Error &&
      /subscription_template_limit|UNIQUE constraint failed: v2_subscribe_templates/.test(
        e.message,
      )
    )
      throw new ApiError(409, "同格式模板名称重复，或已达到 100 个模板上限");
    throw e;
  }
});
templateAdminRoutes.post("/subscribe/template/activate", async (c) => {
  const v = await body(c, mutation.extend({ enabled: z.boolean() })),
    d = db(c.env);
  const [, updated] = await d.batch([
    // Deactivate another template only if this exact target revision still exists.
    d.statement(
      "UPDATE v2_subscribe_templates SET enabled=0,revision=revision+1,updated_at=unixepoch() WHERE enabled=1 AND id<>? AND ?=1 AND format=(SELECT format FROM v2_subscribe_templates WHERE id=? AND revision=?)",
      [v.id, +v.enabled, v.id, v.revision],
    ),
    d.statement(
      "UPDATE v2_subscribe_templates SET enabled=?,revision=revision+1,updated_at=unixepoch() WHERE id=? AND revision=? RETURNING *",
      [+v.enabled, v.id, v.revision],
    ),
    d.statement(
      "INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,'subscribe.template.activate',?,? WHERE changes()>0",
      [
        c.get("user").id,
        String(v.id),
        JSON.stringify({ revision: v.revision, enabled: v.enabled }),
      ],
    ),
  ]);
  if (!updated!.results.length)
    throw new ApiError(409, "模板已被修改或删除，请刷新后重试");
  return c.json({
    data: decode(updated!.results[0] as unknown as TemplateRow),
  });
});
templateAdminRoutes.post("/subscribe/template/drop", async (c) => {
  const v = await body(c, mutation),
    d = db(c.env);
  const [deleted] = await d.batch([
    d.statement(
      "DELETE FROM v2_subscribe_templates WHERE id=? AND revision=? RETURNING id",
      [v.id, v.revision],
    ),
    d.statement(
      "INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,'subscribe.template.drop',?,? WHERE changes()>0",
      [
        c.get("user").id,
        String(v.id),
        JSON.stringify({ revision: v.revision }),
      ],
    ),
  ]);
  if (!deleted!.results.length)
    throw new ApiError(409, "模板已被修改或删除，请刷新后重试");
  return c.json({ data: true });
});
