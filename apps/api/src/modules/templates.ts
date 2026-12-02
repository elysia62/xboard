import { Hono } from "hono";
import { z } from "zod";
import {
  id,
  defaultTemplateSources,
  templateClients,
  templateFormat,
  nativeSubscriptionTemplateInput,
  templateRevision,
  type ActiveSubscriptionTemplates,
  type SubscriptionTemplate,
  type TemplateEditorValue,
  type TemplateFormat,
  type TemplateSourceSyntax,
} from "@xboard/contracts";
import { normalize_subscription_template } from "@xboard/wasm/worker";
import type { AppEnv, Env } from "../env";
import { ApiError, audit, body, db, page, queryId } from "../lib";

type TemplateRow = Omit<SubscriptionTemplate, "content"> & {
  content: string;
  source: string | null;
  syntax: TemplateSourceSyntax | null;
};
const decode = (row: TemplateRow): SubscriptionTemplate => ({
  id: row.id,
  name: row.name,
  format: row.format,
  content: JSON.parse(row.content) as SubscriptionTemplate["content"],
  enabled: row.enabled,
  revision: row.revision,
  created_at: row.created_at,
  updated_at: row.updated_at,
});
export async function activeTemplates(
  env: Env,
): Promise<ActiveSubscriptionTemplates> {
  // The revision and active rows are read in a single D1 statement. Never trust an old KV pointer.
  const rows = await db(env).all<TemplateRow & { global_revision: number }>(
    "SELECT t.id,t.name,t.format,t.content,t.revision,r.value AS global_revision FROM revisions r LEFT JOIN v2_subscribe_templates t ON t.enabled=1 WHERE r.key='subscription_templates' ORDER BY t.format",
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
function editorValue(
  format: TemplateFormat,
  row?: TemplateRow,
): TemplateEditorValue {
  const source = row
    ? (row.source ?? JSON.stringify(JSON.parse(row.content), null, 2) + "\n")
    : defaultTemplateSources[format];
  return {
    format,
    source,
    id: row?.id ?? null,
    revision: row?.revision ?? null,
  };
}

templateAdminRoutes.get("/subscribe/template/editor", async (c) => {
  const rows = await db(c.env).all<TemplateRow>(
    "SELECT * FROM v2_subscribe_templates WHERE enabled=1",
  );
  return c.json({
    data: templateFormat.options.map((format) =>
      editorValue(
        format,
        rows.find((row) => row.format === format),
      ),
    ),
  });
});

const editorInput = z
  .strictObject({
    format: templateFormat,
    source: z
      .string()
      .max(65536)
      .refine(
        (value) => new TextEncoder().encode(value).byteLength <= 65536,
        "模板不能超过 64 KiB",
      ),
    id: id.nullable(),
    revision: templateRevision.nullable(),
  })
  .refine(
    (value) => (value.id === null) === (value.revision === null),
    "模板版本无效",
  );

templateAdminRoutes.post("/subscribe/template/editor", async (c) => {
  const v = await body(c, editorInput);
  const client = templateClients[v.format];
  const source = v.source.trim() ? v.source : defaultTemplateSources[v.format];
  // Imported or API-managed INI profiles can have JSON-only filtering options.
  // Keep that JSON editable losslessly if it appears in the native editor.
  const syntax =
    client.syntax === "ini" && source.trimStart().startsWith("{")
      ? "json"
      : client.syntax;
  let content: string;
  try {
    content = normalize_subscription_template(
      v.format,
      syntax === "json" && client.syntax === "ini" ? "json" : "editor",
      source,
    );
  } catch (error) {
    throw new ApiError(
      422,
      error instanceof Error ? error.message : "订阅模板无效",
      "invalid_subscription_template",
    );
  }
  const d = db(c.env);
  const save =
    v.id === null
      ? d.statement(
          "INSERT INTO v2_subscribe_templates(name,format,content,source,syntax,enabled) SELECT CASE WHEN EXISTS(SELECT 1 FROM v2_subscribe_templates WHERE format=? AND name=?) THEN ? ELSE ? END,?,?,?,?,1 WHERE NOT EXISTS(SELECT 1 FROM v2_subscribe_templates WHERE format=? AND enabled=1) RETURNING *",
          [
            v.format,
            client.name,
            client.name + " " + crypto.randomUUID(),
            client.name,
            v.format,
            content,
            source,
            syntax,
            v.format,
          ],
        )
      : d.statement(
          "UPDATE v2_subscribe_templates SET content=?,source=?,syntax=?,revision=revision+1,updated_at=unixepoch() WHERE format=? AND id=? AND revision=? AND enabled=1 RETURNING *",
          [content, source, syntax, v.format, v.id, v.revision],
        );
  try {
    const [result] = await d.batch([
      save,
      d.statement(
        "INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,'subscribe.template.save',?,? WHERE changes()>0",
        [c.get("user").id, v.format, JSON.stringify({ revision: v.revision })],
      ),
    ]);
    const row = result!.results[0] as unknown as TemplateRow | undefined;
    if (!row)
      throw new ApiError(
        409,
        "此模板已被修改，请重新载入后核对。",
        "template_conflict",
      );
    return c.json({ data: editorValue(v.format, row) });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes("subscription_template_limit")
    )
      throw new ApiError(409, "已达到 100 个模板上限");
    throw error;
  }
});
templateAdminRoutes.get("/subscribe/template/fetch", async (c) => {
  if (c.req.query("id") !== undefined) {
    const row = await db(c.env).first<TemplateRow>(
      "SELECT id,name,format,content,enabled,revision,created_at,updated_at FROM v2_subscribe_templates WHERE id=?",
      [queryId(c)],
    );
    if (!row) throw new ApiError(404, "模板不存在");
    return c.json({ data: decode(row) });
  }
  const rows = await db(c.env).all<TemplateRow>(
    "SELECT id,name,format,content,enabled,revision,created_at,updated_at FROM v2_subscribe_templates ORDER BY format,enabled DESC,id DESC LIMIT 50 OFFSET ?",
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
          "INSERT INTO v2_subscribe_templates(name,format,content,source,syntax) VALUES(?,?,?,?,?) RETURNING *",
          [
            v.name,
            v.format,
            content,
            "source" in v ? v.source : null,
            "syntax" in v ? v.syntax : null,
          ],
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
        "UPDATE v2_subscribe_templates SET name=?,content=?,source=?,syntax=?,revision=revision+1,updated_at=unixepoch() WHERE id=? AND revision=? AND format=? RETURNING *",
        [
          v.name,
          content,
          "source" in v ? v.source : null,
          "syntax" in v ? v.syntax : null,
          v.id,
          v.revision!,
          v.format,
        ],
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
