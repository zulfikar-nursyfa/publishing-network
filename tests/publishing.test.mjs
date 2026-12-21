import assert from "node:assert/strict";
import { test } from "node:test";
import { publishArticle } from "@/lib/publishing/publish";
import { unpublishArticle } from "@/lib/publishing/unpublish";
import { checkLivePost } from "@/lib/publishing/live-check";
import { automationBlockReason } from "@/lib/automation/policy";
import { reviewReasons } from "@/lib/automation/auto-publish";
import { slotsOn } from "@/lib/schedule";

function setup({
  status = "approved",
  existing = null,
  postStatus = "publish",
  category = { name: "News", wpTermId: 7 },
  originalPublishedAt,
  duplicateImage = false,
} = {}) {
  const calls = { created: 0, updated: 0, confirmed: 0, unpublished: 0 };
  const post = { id: 42, status: postStatus, link: "https://example.test/post" };
  const context = {
    article: { id: "a", websiteId: "s", status, title: "Title", body: "Body", originalPublishedAt },
    website: { id: "s", language: "en", archived: false },
    sources: [],
    connection: {},
    category,
    image: duplicateImage ? { id: "duplicate", storagePath: "s/a/duplicate.png" } : null,
  };
  const store = {
    claim: async () => ({ id: "p", attemptCount: 1, maxAttempts: 5 }),
    loadContext: async () => context,
    imageProblem: async () => (duplicateImage ? "Replace the reused featured image." : null),
    markFailed: async () => {},
    markSucceeded: async (input) => {
      calls.confirmed++;
      calls.publishedAt = input.publishedAt;
    },
    markUnpublished: async () => {
      calls.unpublished++;
      return true;
    },
    audit: async () => {},
  };
  const wordpress = {
    findPostByArticleId: async () => existing && post,
    ensureTags: async () => [],
    createPost: async (fields) => {
      calls.created++;
      calls.date = fields.date;
      return post;
    },
    updatePost: async () => {
      calls.updated++;
      return { ...post, status: "publish" };
    },
    getPost: async () => ({ ...post, status: "publish" }),
    updatePostStatus: async (_id, next) => ({ ...post, status: next }),
  };
  const publish = (options) => publishArticle("a", null, store, () => wordpress, options);
  const unpublish = () => unpublishArticle("a", null, null, store, () => wordpress);
  return { calls, publish, unpublish, context, wordpress };
}

test("automatic publishing stops when beforeWrite blocks it", async () => {
  const { calls, publish } = setup();
  assert.equal((await publish({ beforeWrite: async () => "Paused" })).outcome, "failed");
  assert.equal(calls.created, 0);
});

test("manual publishing ignores automation controls", async () => {
  const { calls, publish } = setup();
  assert.equal((await publish()).outcome, "published");
  assert.equal(calls.created, 1);
});

test("an expired preview stops a fresh write without interfering with reconciliation", async () => {
  for (const existing of [false, true]) {
    const { context, calls, publish } = setup({ existing });
    context.article.origin = "automated";
    context.article.seo = { metaDescription: "They will play on 19 December 2000." };
    const result = await publish();
    assert.equal(calls.created, 0);
    if (existing) assert.equal(result.reconciled, true);
    else {
      assert.equal(result.retryable, false);
      assert.match(result.error, /Upcoming event date has passed/);
    }
  }
});

test("an existing WordPress post is reconciled, never duplicated", async () => {
  const { calls, publish } = setup({ existing: true });
  assert.equal((await publish({ beforeWrite: () => "Slot expired" })).outcome, "published");
  assert.equal(calls.created, 0);
});

test("a legacy duplicate featured image blocks a new write but allows reconciliation", async () => {
  const { calls, publish } = setup({ duplicateImage: true });
  const result = await publish();
  assert.equal(result.outcome, "failed");
  assert.equal(result.retryable, false);
  assert.match(result.error, /reused featured image/);
  assert.equal(calls.created, 0);
  const reconciled = setup({ existing: true, duplicateImage: true });
  assert.equal((await reconciled.publish()).outcome, "published");
  assert.equal(reconciled.calls.created, 0);
});

test("republishing after unpublish sends the approved content into the draft", async () => {
  const { calls, publish } = setup({ existing: true, postStatus: "draft" });
  assert.equal((await publish()).outcome, "published");
  assert.deepEqual([calls.created, calls.updated], [0, 1]);
});

test("unpublishing turns the post into a draft and records it", async () => {
  const { calls, unpublish } = setup({ status: "published", existing: true });
  assert.equal((await unpublish()).outcome, "unpublished");
  assert.equal(calls.unpublished, 1);
  assert.equal((await setup({ status: "approved" }).unpublish()).outcome, "failed");
});

test("a copied article is published with its original date", async () => {
  const { calls, publish } = setup({ originalPublishedAt: "2024-03-05T10:00:00+00:00" });
  assert.equal((await publish()).outcome, "published");
  assert.deepEqual([calls.date, calls.publishedAt], ["2024-03-05T10:00:00+00:00", "2024-03-05T10:00:00+00:00"]);
  const fresh = setup();
  await fresh.publish();
  assert.deepEqual([fresh.calls.date, fresh.calls.publishedAt], [null, null]);
});

test("a published article without its WordPress post needs a person", async () => {
  assert.equal((await setup({ status: "published" }).publish()).outcome, "failed");
});

test("unapproved articles cannot publish", async () => {
  assert.equal((await setup({ status: "draft" }).publish()).outcome, "failed");
});

test("articles without a category never reach WordPress", async () => {
  const { calls, publish } = setup({ category: null });
  assert.equal((await publish()).outcome, "failed");
  assert.equal(calls.created, 0);
});

test("the live check reports noindex, error pages and a foreign canonical", async () => {
  const page =
    (html, status = 200) =>
    async () => ({
      ok: status < 400,
      status,
      url: "https://site.test/post/",
      headers: new Headers(),
      text: async () => html,
    });
  assert.equal(
    (await checkLivePost("https://site.test/post/", page('<link rel="canonical" href="https://site.test/post" />'))).ok,
    true,
  );
  const noindex = await checkLivePost(
    "https://site.test/post/",
    page("<meta name='robots' content='noindex, nofollow' />"),
  );
  assert.match(noindex.problems[0], /noindex/);
  assert.equal((await checkLivePost("https://site.test/post/", page("", 404))).ok, false);
  const moved = await checkLivePost(
    "https://site.test/post/",
    page('<link rel="canonical" href="https://other.test/x" />'),
  );
  assert.match(moved.problems[0], /canonical/);
});

test("automated articles skip review only when every condition holds", () => {
  const clean = {
    draft: { sensitive: false },
    research: { corroboration: { met: true } },
    verification: { passed: true },
    warnings: [],
  };
  const allowed = { website: { automation_mode: "automatic" }, category: { auto_publish_allowed: true }, state: clean };
  assert.deepEqual(reviewReasons(allowed), []);
  assert.equal(reviewReasons({ ...allowed, website: { automation_mode: "review" } }).length, 1);
  assert.equal(reviewReasons({ ...allowed, category: null }).length, 1);
  assert.equal(reviewReasons({ ...allowed, state: { ...clean, draft: { sensitive: true } } }).length, 1);
  assert.equal(reviewReasons({ ...allowed, state: { ...clean, warnings: ["Unsupported claim"] } }).length, 1);
  assert.equal(reviewReasons({ ...allowed, state: {} }).length, 2);
});

test("Cairo slots follow daylight saving", () => {
  assert.equal(slotsOn("2026-01-01", ["08:00"], "Africa/Cairo")[0].toISOString(), "2026-01-01T06:00:00.000Z");
  assert.equal(slotsOn("2026-07-01", ["08:00"], "Africa/Cairo")[0].toISOString(), "2026-07-01T05:00:00.000Z");
});

test("automation controls fail closed", () => {
  const site = { automation_mode: "review" };
  assert.equal(automationBlockReason(site, { automation_paused: false }), null);
  assert.equal(automationBlockReason(site, { automation_paused: true }), "Network automation is paused");
  assert.equal(automationBlockReason({ automation_mode: "off" }, {}), "Website automation is off");
  assert.ok(automationBlockReason(site, null));
});

test("a custom position requires connector support before any upload or write", async () => {
  const { context, wordpress, calls, publish } = setup();
  context.image = { id: "image", storagePath: "site/image.jpg", position: { x: 0, y: 80 } };
  wordpress.getStatus = async () => ({ plugin_version: "2.1.0" });
  const result = await publish();
  assert.equal(result.outcome, "failed");
  assert.match(result.error, /connector/);
  assert.equal(calls.created, 0);
});

test("position follows the selected upload on create and republish without changing reconciliation", async () => {
  for (const existing of [false, true]) {
    const { context, wordpress, publish } = setup({ existing, postStatus: existing ? "draft" : "publish" });
    context.image = { id: "image", wpMediaId: 123, position: { x: 90, y: 0 } };
    wordpress.getStatus = async () => ({ featured_image_position: true });
    let sent;
    wordpress[existing ? "updatePost" : "createPost"] = async (...args) => {
      sent = args.at(-1);
      return { id: 42 };
    };
    assert.equal((await publish()).outcome, "published");
    assert.deepEqual(sent.imagePosition, { x: 90, y: 0 });
    assert.equal(sent.featuredMediaId, 123);
  }
  const { context, publish, calls } = setup({ existing: true });
  context.image = { id: "image", wpMediaId: 123, position: { x: 10, y: 20 } };
  assert.equal((await publish()).outcome, "published");
  assert.equal(calls.updated, 0);
});

test("test markers keep the normal manual, scheduled, republish and reconciliation paths", async () => {
  for (const options of [
    {},
    { existing: true, postStatus: "draft" },
    { originalPublishedAt: "2026-01-01T10:00:00Z" },
  ]) {
    for (const field of ["image", "inlineImages"]) {
      const f = setup(options);
      const image = {
        id: "test",
        internal_test: true,
        storagePath: "web.jpg",
        wpMediaId: 12,
        wpMediaUrl: "https://example.test/web.jpg",
      };
      f.context[field] = field === "image" ? image : [image];
      f.wordpress.mediaUrl = async () => "https://example.test/web.jpg";
      f.wordpress.uploadMedia = assert.fail;
      const outcome = await f.publish({ beforeWrite: () => null });
      assert.equal(outcome.outcome, "published", outcome.error);
      assert.equal(f.calls.created + f.calls.updated, 1);
    }
  }
  const live = setup({ existing: true });
  live.context.image = { internal_test: true, storagePath: "test.jpg" };
  assert.equal((await live.publish()).reconciled, true);
});
