import assert from "node:assert/strict";
import test from "node:test";
import { articleImageSchema, featuredImageSchema } from "@/lib/validation";
import { createWordPressClient, REQUIRED_PLUGIN_VERSION } from "@/lib/wordpress/client";
import { connectorSource, connectorVersion } from "@/lib/wordpress/connector-package";

test("featured positions accept whole percentages, including edges, or a deliberate reset", () => {
  const base = { source_kind: "owned", alt_text: "Original" };
  const parse = (focal_x, focal_y) => featuredImageSchema.safeParse({ ...base, focal_x, focal_y });
  assert.deepEqual(parse("0", "100").data, { ...articleImageSchema.parse(base), focal_x: 0, focal_y: 100 });
  assert.deepEqual(parse("", "").data, { ...articleImageSchema.parse(base), focal_x: null, focal_y: null });
  for (const bad of ["  ", "NaN", "-1", "101", "1.2", "1e1", "4;display:none", "", undefined]) {
    assert.equal(parse(bad, "50").success, false);
    assert.equal(parse("50", bad).success, false);
  }
  assert.equal(parse().success, false);
  assert.equal(
    featuredImageSchema.safeParse({ ...base, source_kind: "press", focal_x: "0", focal_y: "0" }).success,
    false,
  );
  assert.equal("focal_x" in articleImageSchema.parse({ ...base, focal_x: "10", focal_y: "20" }), false);
});

test("the connector and dashboard agree on attachment-specific positions, replacement and clearing", async () => {
  const source = await connectorSource("https://dash.example", Buffer.alloc(32, 1).toString("base64"));
  assert.equal(connectorVersion(source), REQUIRED_PLUGIN_VERSION);
  const sent = [];
  const wp = createWordPressClient(
    { baseUrl: "https://wp.example", username: "u", appPassword: "p" },
    {
      fetch: async (_url, init) => {
        sent.push(JSON.parse(init.body));
        return Response.json({ id: 42 });
      },
    },
  );
  const post = {
    articleId: "id",
    title: "Title",
    content: "Body",
    status: "publish",
    featuredMediaId: 81,
    imagePosition: { x: 0, y: 100 },
  };
  await wp.createPost(post);
  await wp.updatePost(42, { ...post, featuredMediaId: 82, imagePosition: { x: 50, y: 50 } });
  await wp.updatePost(42, { ...post, imagePosition: null });
  await wp.updatePost(42, { ...post, featuredMediaId: null });
  assert.deepEqual(
    sent.map((row) => row.meta.pn_featured_position),
    ["81:0,100", "82:50,50", "", ""],
  );
  assert.ok(sent.every((row) => row.meta.pn_article_id === "id"));
  assert.equal(sent[3].featured_media, 0);
});
