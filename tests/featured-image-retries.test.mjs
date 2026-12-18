import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { fileIdentity } from "@/lib/storage/article-images";
import { visualHashes } from "@/lib/storage/visual-match";
import { pickImage } from "@/lib/automation/drafting/illustrate";
import { imagePrompt } from "@/lib/automation/drafting/prompts";
import { rememberRejected } from "@/lib/automation/drafting/rejected-images";
import { imageCandidates, selectSourceImage } from "@/lib/automation/drafting/source-images";
import { automationFixture } from "./automation-fixture.mjs";

function fixture() {
  const db = automationFixture({ article_images: [], featured_image_index: [] });
  const deleted = [];
  db.rpc = async () => ({ data: false });
  db.storage = {
    from: () => ({
      remove: async (paths) => {
        deleted.push(...paths);
        return {};
      },
    }),
  };
  return {
    db,
    deleted,
    article: { website_id: "ar", id: "a" },
    job: { state: {} },
    website: { ai_model: "test", language: "ar" },
    draft: { title: "التكنولوجيا في المدارس" },
    story: {},
    sources: [],
    assertControls: async () => {},
  };
}

const photo = (width) =>
  sharp({ create: { width, height: 720, channels: 3, background: "navy" } })
    .jpeg()
    .toBuffer();

test("an Arabic draft can use the fifth photo after a rejection, a local duplicate, an English crop and a broken link", async () => {
  const ctx = fixture();
  const rejected = await photo(1250);
  rememberRejected(ctx.job.state, [{ identity: fileIdentity(rejected), hashes: [] }]);
  const used = await photo(1300);
  ctx.db.tables.article_images.push({
    website_id: "ar",
    article_id: "other",
    role: "featured",
    image_identity: fileIdentity(used),
  });
  const original = await sharp({ create: { width: 1280, height: 720, channels: 3, background: "white" } })
    .composite([
      {
        input: Buffer.from(
          '<svg width="1280" height="720">' +
            Array.from({ length: 12 }, (_, i) => `<rect x="${300 + i * 60}" width="28" height="720"/>`).join("") +
            "</svg>",
        ),
      },
    ])
    .jpeg()
    .toBuffer();
  const hashes = await visualHashes(original);
  assert.ok(hashes.length);
  ctx.db.tables.featured_image_index.push({ id: "en-photo", website_id: "en", article_id: "english", hashes });
  const alternative = await photo(1400);
  const files = [rejected, used, await sharp(original).jpeg({ quality: 72 }).toBuffer(), null, alternative];
  const pages = files.map((_, i) => ({
    url: `https://source.test/news/${i}`,
    image_url: `https://source.test/${i}.jpg`,
    publisher: "Source",
  }));
  const candidates = imageCandidates(ctx.story, [], pages);
  let screens = 0;
  const picked = await selectSourceImage(ctx, candidates, {
    download: async (url) => files[pages.findIndex((page) => page.image_url === url)],
    generate: async (_db, _job, _worker, { previews, prompt }) => {
      screens++;
      assert.equal(previews.length, 1);
      assert.match(prompt, /16:9 and square/);
      const sheet = await sharp(Buffer.from(previews[0], "base64")).metadata();
      assert.equal(sheet.width, 448);
      assert.equal(sheet.height, Math.round((448 * 720) / 1400) + 8 + 144);
      return { choice: 1 };
    },
  });
  assert.equal(screens, 1);
  assert.equal(picked.candidate.pageUrl, pages[4].url);
  assert.deepEqual(picked.file.bytes, alternative);
});

test("a competing attachment is remembered and retried, while an unknown save result keeps the file", async () => {
  const ctx = fixture();
  const bytes = await photo(1200);
  const path = "ar/a/option.jpg";
  ctx.job.state.pending_illustration = { storage_path: path };
  const providers = { download: async () => ({ bytes }), screen: async () => true };
  const unknown = await pickImage(
    ctx,
    async () => {
      throw Error("Lost response");
    },
    providers,
  );
  assert.equal(unknown.retry, false);
  assert.deepEqual(ctx.deleted, []);
  const conflict = await pickImage(
    ctx,
    async () => {
      throw Object.assign(Error("Photo taken"), { code: "PN001" });
    },
    providers,
  );
  assert.equal(conflict.retry, true);
  assert.deepEqual(ctx.deleted, [path]);
  rememberRejected(ctx.job.state, conflict.rejected);
  ctx.job.state.illustration_retry = true;
  const repeated = await pickImage(ctx, assert.fail, { ...providers, screen: assert.fail });
  assert.match(repeated.warnings[0], /already rejected/);
  assert.equal(repeated.retry, false);
});

test("a photo taken by the other edition between leases is excluded before paying for screening", async () => {
  const ctx = fixture();
  const hashes = ["a".repeat(36)];
  ctx.db.tables.featured_image_index.push({ id: "other", article_id: "en", hashes });
  ctx.job.state.pending_illustration = { storage_path: "ar/a/pending.jpg", hashes };
  const result = await pickImage(ctx, assert.fail, {
    download: async () => ({ bytes: await photo(1280) }),
    screen: assert.fail,
  });
  assert.equal(result.retry, true);
  assert.deepEqual(result.rejected[0].hashes, hashes);
  assert.deepEqual(ctx.deleted, ["ar/a/pending.jpg"]);
});

test("subsequent re-checks vary the illustration framing independently for each edition", () => {
  const draft = { title: "One story" };
  const prompts = ["en", "ar"].flatMap((language) =>
    [0, 1, 2].map((count) => imagePrompt(draft, "general", false, language, count)),
  );
  assert.equal(new Set(prompts).size, 6);
});

test("a rejected illustration automatically gives way to a different screened file on the next attempt", async () => {
  const ctx = fixture();
  const state = ctx.job.state;
  const first = "ar/a/first.jpg";
  const second = "ar/a/second.jpg";
  state.pending_illustration = { storage_path: first };
  const providers = {
    download: async (_db, path) => ({ bytes: await photo(path === first ? 1280 : 1360) }),
    screen: async () => null,
    generate: async () => ({ storage_path: second }),
  };
  const rejected = await pickImage(ctx, assert.fail, providers);
  assert.equal(rejected.retry, true);
  rememberRejected(state, rejected.rejected);
  delete state.pending_illustration;
  state.illustration_retry = rejected.retry;
  const { pending } = await pickImage(ctx, assert.fail, providers);
  state.pending_illustration = pending;
  const saved = await pickImage(ctx, undefined, { ...providers, screen: async (_context, photos) => photos[0] });
  assert.deepEqual(ctx.deleted, [first]);
  assert.equal(saved.image.storage_path, second);
  assert.notEqual(saved.visual.identity, state.rejected_images[0].identity);
  assert.deepEqual(saved.warnings, []);
});
