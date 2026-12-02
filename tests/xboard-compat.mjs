import assert from "node:assert/strict";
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
  assert.deepEqual(Object.keys(guest).sort(), [
    "body",
    "category",
    "id",
    "title",
    "updated_at",
  ]);
  assert.ok(!guest.body.includes("PRIVATE-INSTRUCTIONS"));
  assert.ok(!guest.body.includes("token="));
  await api("/api/v1/guest/knowledge/fetch?id=" + hidden.id, 0, undefined, 404);
  assert.deepEqual(await api(U + "/knowledge/getCategory?language=en"), [
    "Help",
  ]);
  assert.equal(
    (await api(U + "/knowledge/fetch?language=zh-cn&keyword=Setup")).Help
      .length,
    1,
  );
  assert.equal(
    (await api(U + "/knowledge/fetch?language=en")).Help[0].id,
    en.id,
  );
  assert.deepEqual(await api(U + "/knowledge/fetch?category=Other"), []);
  assert.deepEqual(
    await api(U + "/knowledge/fetch?keyword=PRIVATE-INSTRUCTIONS"),
    [],
    "Restricted content cannot leak via search membership",
  );
  const grouped = await api(U + "/knowledge/fetch");
  assert.deepEqual(grouped, { Help: [guest] });
  await h.grant(2);
  let article = await api(U + "/knowledge/fetch?id=" + id);
  const sub = await api(U + "/getSubscribe");
  const { token } = await one("SELECT token FROM v2_user WHERE id=2");
  assert.equal(sub.subscribe_url, "https://api.test/s/" + token);
  assert.ok(!guest.body.includes(token));
  const config = await api("/api/v2/client/app/getConfig?token=" + token, 0);
  assert.equal(config.features.enable_knowledge_base, true);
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
  const unicode = await api(A + "/knowledge/save", 1, {
    ...draft,
    language: "fr",
    category: "Unicode",
    title: "ÉCOLE publique",
    content:
      "ÜBER den Wolken\n{{subscribeUrl}}\n<!--access start-->RÉSERVÉ<!--access end-->",
  });
  for (const [reader, prefix, active] of [
    [0, "/api/v1/guest", false],
    [3, U, false],
    [2, U, true],
  ]) {
    for (const keyword of ["école", "ÉCOLE", "über", "ÜBER"]) {
      const matches = await api(
        prefix +
          "/knowledge/fetch?language=fr&keyword=" +
          encodeURIComponent(keyword),
        reader,
      );
      assert.deepEqual(
        Object.values(matches)
          .flat()
          .map((item) => item.id),
        [unicode.id],
        `Unicode public search must agree for reader ${reader}: ${keyword}`,
      );
      assert.equal(matches.Unicode[0].body.includes("RÉSERVÉ"), active);
      assert.equal(matches.Unicode[0].body.includes(token), active);
    }
    for (const keyword of ["réservé", "RÉSERVÉ"]) {
      const matches = await api(
        prefix +
          "/knowledge/fetch?language=fr&keyword=" +
          encodeURIComponent(keyword),
        reader,
      );
      assert.deepEqual(
        Object.values(matches)
          .flat()
          .map((item) => item.id),
        active ? [unicode.id] : [],
        "Unicode restricted text must not leak through search membership",
      );
    }
  }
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
  const removed = await api(A + "/knowledge/save", 1, {
    ...draft,
    title: "Retired article",
  });
  assert.equal(
    (await one("SELECT MAX(id) AS id FROM v2_knowledge")).id,
    removed.id,
  );
  await api(A + "/knowledge/drop", 1, removed);
  const replacement = await api(A + "/knowledge/save", 1, {
    ...draft,
    title: "New independent article",
    content: "Fresh article must survive stale editor actions.",
  });
  assert.ok(
    replacement.id > removed.id,
    "Deleting the highest article ID must not make it available for reuse",
  );
  assert.deepEqual(
    (await api(A + "/knowledge/fetch?search=NEW%20INDEPENDENT", 1)).items.map(
      (row) => row.id,
    ),
    [replacement.id],
  );
  assert.deepEqual((await api(A + "/knowledge/fetch?search=%25", 1)).items, []);
  const pageOne = await api(A + "/knowledge/fetch?page_size=1", 1);
  const pageTwo = await api(A + "/knowledge/fetch?page=2&page_size=1", 1);
  assert.ok(pageOne.total >= 2);
  assert.equal(pageTwo.total, pageOne.total);
  assert.equal(pageOne.items.length, 1);
  assert.notEqual(pageOne.items[0].id, pageTwo.items[0].id);
  assert.ok(!("content" in pageOne.items[0]));
  const beforeOrder = await api(A + "/knowledge/sort", 1);
  const afterOrder = beforeOrder.slice().reverse();
  const permutation = {
    ids: afterOrder.map((row) => row.id),
    revisions: afterOrder.map((row) => row.revision),
  };
  await api(A + "/knowledge/sort", 1, permutation);
  assert.deepEqual(
    (await api(A + "/knowledge/fetch", 1)).items.map((row) => row.id),
    permutation.ids,
  );
  await api(A + "/knowledge/sort", 1, permutation, 409);
  const freshArticle = await api(
    A + "/knowledge/detail?id=" + replacement.id,
    1,
  );
  const auditCount = async () =>
    (
      await one(
        "SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'knowledge.%'",
      )
    ).n;
  const successfulActions = await auditCount();
  for (const [action, input] of [
    ["save", { ...draft, ...removed, title: "Stale overwrite" }],
    ["show", { ...removed, show: false }],
    ["drop", removed],
  ]) {
    await api(A + "/knowledge/" + action, 1, input, 409);
    assert.deepEqual(
      await api(A + "/knowledge/detail?id=" + replacement.id, 1),
      freshArticle,
      `Stale ${action} must not modify the new article or its revision`,
    );
    assert.equal(
      await auditCount(),
      successfulActions,
      `Rejected ${action} must not write a successful knowledge audit`,
    );
  }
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
    "✓ Xboard login and knowledge feature declaration; languages/categories, Unicode search, private credentials, edit conflicts and deleted article identity guards",
  );
} finally {
  await h.dispose();
}
