import assert from "node:assert/strict";
import test from "node:test";
import { createWordPressClient } from "@/lib/wordpress/client";
import { loadPreview, wordpressPreviewPayload } from "@/lib/publishing/preview";
import { connectorSource } from "@/lib/wordpress/connector-package";

const connection = { baseUrl: "https://wp.example/blog/wp-json/", username: "test", appPassword: "test" };
const article = Object.freeze({
  id: "story",
  website_id: "site",
  title: "A headline",
  excerpt: "Short",
  status: "in_review",
  category_id: "topic",
  body: "Body\n\n[image:12345678-1234-1234-1234-123456789000]",
});

// No database write methods or administrator access in the preview loader.
function fixture() {
  const signed = [];
  const tables = {
    article_sources: [{ article_id: "story", website_id: "site", url: "https://news.example", title: "Source" }],
    categories: [{ id: "topic", website_id: "site", name: "News", wp_term_id: 71 }],
    article_images: [
      { article_id: "story", website_id: "other", role: "featured", storage_path: "other-site.jpg" },
      { article_id: "other", website_id: "site", role: "featured", storage_path: "other-article.jpg" },
      {
        article_id: "story",
        website_id: "site",
        role: "featured",
        storage_path: "feature.jpg",
        source_kind: "ai_generated",
        focal_x: 0,
        focal_y: 100,
        alt_text: "Featured",
        wp_media_id: 87,
      },
      {
        article_id: "story",
        website_id: "site",
        role: "inline",
        storage_path: "inline.jpg",
        alt_text: "Photo",
        id: "12345678-1234-1234-1234-123456789000",
      },
      { article_id: "story", website_id: "site", role: "inline", storage_path: "unused.jpg", id: "unused" },
    ],
  };
  const db = {
    from(table) {
      let data = tables[table];
      return {
        select() {
          return this;
        },
        eq(k, v) {
          data = data.filter((row) => row[k] === v);
          return this;
        },
        order() {
          return { data };
        },
        maybeSingle() {
          return { data: data[0] };
        },
        in(k, values) {
          return { data: data.filter((row) => values.includes(row[k])) };
        },
      };
    },
    storage: {
      from(bucket) {
        assert.equal(bucket, "article-images");
        return {
          createSignedUrls(paths, ttl) {
            assert.equal(ttl, 600);
            signed.push(...paths);
            return { data: paths.map((path) => ({ path, signedUrl: "https://storage.example/" + path })) };
          },
        };
      },
    },
  };
  return { db, signed, tables };
}

test("internal photos remain visible in the dashboard and WordPress preview", async () => {
  const { db, tables } = fixture();
  for (const path of ["feature.jpg", "inline.jpg"]) {
    const row = tables.article_images.find((i) => i.storage_path === path);
    row.internal_test = true;
    const preview = await loadPreview(db, article, "en", 600);
    assert.match(preview.image.src, /feature.jpg/);
    assert.match(preview.content, /inline.jpg/);
    assert.equal(wordpressPreviewPayload(article, preview).image.src, preview.image.src);
    row.internal_test = false;
  }
});

test("saved preview scopes all reads and sends only the chosen and placed photos", async () => {
  const { db, signed } = fixture();
  const payload = wordpressPreviewPayload(article, await loadPreview(db, article, "ar", 600));
  assert.deepEqual(signed, ["feature.jpg", "inline.jpg"]);
  assert.equal(payload.category, 71);
  assert.deepEqual(payload.image.position, { x: 0, y: 100 });
  assert.equal(payload.image.src, "https://storage.example/feature.jpg");
  assert.match(payload.content, /inline\.jpg/);
  assert.match(payload.content, /رسم توضيحي/);
  assert.match(payload.content, /https:\/\/news.example/);
  assert.doesNotMatch(JSON.stringify(payload), /wp_media_id|pn_article_id|article_id|status|storage_path/);
  assert.equal(article.status, "in_review");
});

test("a missing placed image prevents a misleading preview and a story without images is allowed", async () => {
  const { db, tables } = fixture();
  tables.article_images = [];
  assert.equal(wordpressPreviewPayload(article, await loadPreview(db, article, "en", 600)), null);
  const plain = { ...article, body: "Text", category_id: null };
  const result = wordpressPreviewPayload(plain, await loadPreview(db, plain, "en", 600));
  assert.equal(result.image, null);
  assert.equal(result.category, null);
});

test("preview posts once to the dedicated endpoint and returns only the configured URL and opaque token", async () => {
  const token = "a".repeat(64);
  const calls = [];
  const wp = createWordPressClient(connection, {
    fetch: async (url, init) => {
      calls.push([url, init.method, JSON.parse(init.body)]);
      return Response.json({ token, url: "https://other.example/" });
    },
  });
  const snapshot = { title: "WordPress preview", content: "Saved text" };
  assert.deepEqual(await wp.preparePreview(snapshot), { url: "https://wp.example/blog/?pn_preview=1", token });
  assert.deepEqual(calls, [["https://wp.example/blog/wp-json/publishing-network/v1/preview", "POST", snapshot]]);
});

test("old connectors and invalid tokens fail without creating a real post", async () => {
  for (const status of [404, 200]) {
    let calls = 0;
    const wp = createWordPressClient(connection, {
      fetch: async () => {
        calls++;
        return Response.json({ token: "bad" }, { status });
      },
    });
    await assert.rejects(wp.preparePreview({}), status === 404 ? /2\.3\.0/ : /valid preview/);
    assert.equal(calls, 1);
  }
});

test("the downloadable single-file plugin includes the preview handler", async () => {
  const source = await connectorSource("https://dash.example", Buffer.alloc(32, 1).toString("base64"));
  assert.match(source, /class PN_Article_Preview/);
  assert.doesNotMatch(source, /require_once .*preview\.php|wp_insert_post\(|wp_update_post\(|wp_publish_post\(/);
});
