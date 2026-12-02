import { Hono } from "hono";
import {
  subscriptionUrl,
  type PublishedKnowledgeArticle,
} from "@xboard/contracts";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError, available, db, queryId, settings } from "../lib";
import { knowledgeLanguage } from "../knowledge-language";

export const knowledgeRoutes = new Hono<AppEnv>();
knowledgeRoutes.get("/knowledge/languages", async (c) =>
  c.json({
    data: (
      await db(c.env).all<{ language: string }>(
        "SELECT DISTINCT language FROM v2_knowledge WHERE show=1 ORDER BY language LIMIT 2000",
      )
    ).map((row) => row.language),
  }),
);
knowledgeRoutes.get("/knowledge/getCategory", async (c) => {
  const language = knowledgeLanguage.parse(c.req.query("language") ?? "zh-CN");
  return c.json({
    data: (
      await db(c.env).all<{ category: string }>(
        "SELECT DISTINCT category FROM v2_knowledge WHERE show=1 AND language=? ORDER BY category LIMIT 2000",
        [language],
      )
    ).map((row) => row.category),
  });
});
knowledgeRoutes.get("/knowledge/fetch", async (c) => {
  const single = c.req.query("id") !== undefined;
  const input = z
    .object({
      language: knowledgeLanguage.optional(),
      category: z.string().trim().max(60).optional(),
      keyword: z.string().trim().max(255).default(""),
    })
    .parse({
      language: c.req.query("language"),
      category: c.req.query("category"),
      keyword: c.req.query("keyword"),
    });
  const u = c.get("user"),
    active = u && available(u);
  // Apply the same Unicode case folding to every reader after redaction.
  // SQLite lower() only folds ASCII. Enforce the catalog limit before searching
  // so even a limit error cannot reveal restricted keyword membership.
  // Like Xboard, id selects a published article independently of the listing locale.
  const columns = "id,title,category,content AS body,updated_at";
  const d = db(c.env);
  const rows = single
    ? await d.all<PublishedKnowledgeArticle>(
        `SELECT ${columns} FROM v2_knowledge WHERE show=1 AND id=?`,
        [queryId(c)],
      )
    : await d.all<PublishedKnowledgeArticle>(
        `SELECT ${columns} FROM v2_knowledge WHERE show=1 AND language=? ${input.category === undefined ? "" : "AND category=?"}
         ORDER BY sort,COALESCE(sort_tie,id) DESC,id DESC LIMIT 2001`,
        input.category === undefined
          ? [input.language ?? "zh-CN"]
          : [input.language ?? "zh-CN", input.category],
      );
  if (single && !rows.length) throw new ApiError(404, "文章不存在");
  if (rows.length > 2000)
    throw new ApiError(422, "目录过大，请按语言和分类缩小查询范围");
  c.header("Cache-Control", "private, no-store");
  if (!rows.length) return c.json({ data: [] });
  const url = active
    ? subscriptionUrl(
        c.get("site").api_url,
        u.token,
        c.get("site").subscribe_path,
      )
    : "";
  const values = await settings(c.env);
  const replacements: Record<string, string> = {
    siteName:
      typeof values["site_name"] === "string"
        ? values["site_name"]
        : "Xboard Edge",
    subscribeUrl: url,
    urlEncodeSubscribeUrl: encodeURIComponent(url),
    safeBase64SubscribeUrl: btoa(
      String.fromCharCode(...new TextEncoder().encode(url)),
    )
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", ""),
  };
  const grouped: Record<string, PublishedKnowledgeArticle[]> =
    Object.create(null);
  const keyword = input.keyword.toLowerCase();
  for (const row of rows) {
    let content = row.body;
    // Remove restricted sections before searching or expanding private credentials.
    if (!active)
      content = content.replace(
        /<!--access start-->([\s\S]*?)(?:<!--access end-->|$)/g,
        "需要有效订阅才能查看此内容",
      );
    content = content.replace(/<!--access (?:start|end)-->/g, "");
    if (
      !single &&
      keyword &&
      !(row.title + "\n" + content).toLowerCase().includes(keyword)
    )
      continue;
    content = content.replace(
      /\{\{(siteName|subscribeUrl|urlEncodeSubscribeUrl|safeBase64SubscribeUrl)\}\}/g,
      (match: string, key: string) => replacements[key] ?? match,
    );
    const article = { ...row, body: content };
    if (single) return c.json({ data: article });
    (grouped[row.category] ??= []).push(article);
  }
  return c.json({ data: Object.keys(grouped).length ? grouped : [] });
});
