import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness, A, U } from "./harness.mjs";
const h = await harness();
const { api, run, request, one } = h;
try {
  assert.equal((await api(U + "/checkLogin")).is_login, true);
  const draft = {
    title: "Setup",
    category: "Help",
    content:
      "{{siteName}} {{subscribeUrl}} {{urlEncodeSubscribeUrl}} {{safeBase64SubscribeUrl}}\n<!--access start-->PRIVATE-INSTRUCTIONS<!--access end-->",
    show: true,
    sort: 0,
  };
  const created = await api(A + "/knowledge/save", 1, draft);
  assert.equal(created.revision, 1);
  const id = created.id;
  const en = await api(A + "/knowledge/save", 1, {
    ...draft,
    language: "en",
    title: "English guide",
  });
  const hidden = await api(A + "/knowledge/save", 1, {
    ...draft,
    title: "Draft",
    show: false,
  });
  await api(A + "/knowledge/save", 2, draft, 403);
  await api(A + "/knowledge/save", 1, { ...draft, language: "../../bad" }, 422);
  assert.deepEqual(await api(U + "/knowledge/languages"), ["en", "zh-CN"]);
  const guest = await api("/api/v1/guest/knowledge/fetch?id=" + id, 0);
  assert.equal(guest.language, "zh-CN");
  assert.equal(guest.body, guest.content);
  assert.ok(!guest.body.includes("PRIVATE-INSTRUCTIONS"));
  assert.ok(!guest.body.includes("token="));
  await api("/api/v1/guest/knowledge/fetch?id=" + hidden.id, 0, undefined, 404);
  assert.deepEqual(await api(U + "/knowledge/getCategory?language=en"), [
    "Help",
  ]);
  assert.equal(
    (await api(U + "/knowledge/fetch?language=zh-cn&keyword=Setup")).length,
    1,
  );
  assert.equal((await api(U + "/knowledge/fetch?language=en"))[0].id, en.id);
  assert.deepEqual(await api(U + "/knowledge/fetch?category=Other"), []);
  assert.deepEqual(
    await api(U + "/knowledge/fetch?keyword=PRIVATE-INSTRUCTIONS"),
    [],
    "Restricted content cannot leak via search membership",
  );
  const grouped = await api(U + "/knowledge/fetch?view=grouped");
  assert.equal(grouped.Help.length, 1);
  await h.grant(2);
  let article = await api(U + "/knowledge/fetch?id=" + id);
  const sub = await api(U + "/getSubscribe");
  assert.ok(article.body.includes("PRIVATE-INSTRUCTIONS"));
  assert.ok(article.body.includes(sub.subscribe_url));
  assert.ok(article.body.includes(encodeURIComponent(sub.subscribe_url)));
  assert.ok(
    article.body.includes(Buffer.from(sub.subscribe_url).toString("base64url")),
  );
  assert.equal(
    (await request(U + "/knowledge/fetch?id=" + id)).headers.get(
      "cache-control",
    ),
    "private, no-store",
  );
  await run("UPDATE v2_user SET u=transfer_enable WHERE id=2");
  article = await api(U + "/knowledge/fetch?id=" + id);
  assert.ok(!article.body.includes("PRIVATE-INSTRUCTIONS"));
  assert.ok(!article.body.includes(sub.subscribe_url));
  const edits = await Promise.all(
    ["Updated A", "Updated B"].map((title) =>
      request(A + "/knowledge/save", 1, { ...draft, id, revision: 1, title }),
    ),
  );
  assert.deepEqual(edits.map((r) => r.status).sort(), [200, 409]);
  const current = await api(A + "/knowledge/detail?id=" + id, 1);
  assert.equal(current.revision, 2);
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) n FROM audit_log WHERE action='knowledge.save'",
      )
    ).n,
    1,
  );
  await api(A + "/knowledge/drop", 1, { id, revision: 1 }, 409);
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) n FROM audit_log WHERE action='knowledge.drop'",
      )
    ).n,
    0,
  );
  await api(A + "/knowledge/show", 1, { id, revision: 2, show: false });
  await api(U + "/knowledge/fetch?id=" + id, 2, undefined, 404);
  await api(A + "/knowledge/drop", 1, { id, revision: 3 });
  await api(A + "/knowledge/detail?id=" + id, 1, undefined, 404);
  await run(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<2001)
    INSERT INTO v2_knowledge(title,category,content,show,sort,language)
    SELECT 'Public title '||x,'Threshold','<!--access start-->HIDDEN-KEY<!--access end-->',1,0,'fr' FROM n`);
  for (const keyword of ["HIDDEN-KEY", "ABSENT-KEY"]) {
    const limited = await request(
      "/api/v1/guest/knowledge/fetch?language=fr&keyword=" + keyword,
      0,
    );
    assert.equal(
      limited.status,
      422,
      "Catalog limits must not expose hidden keyword membership",
    );
    const body = await limited.json();
    assert.equal(body.error.message, "目录过大，请按语言和分类缩小查询范围");
  }
  console.log(
    "✓ Xboard login/stat adapters, knowledge languages/categories/access markers, private credentials, literal search and concurrent edit/delete guards",
  );
} finally {
  await h.dispose();
}
