import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { responseSchema, verificationSchema } from "@/lib/automation/draft-checks";
import { pickImage } from "@/lib/automation/drafting/illustrate";
import { photoScreenRequest, screeningProblem } from "@/lib/automation/drafting/photo-screen";
import { screenPhotos, selectSourceImage } from "@/lib/automation/drafting/source-images";
import { wideCropLoss } from "@/lib/image-framing";
import { featuredImageProblem } from "@/lib/storage/featured-check";
import { readFeaturedFile } from "@/lib/storage/featured-index";
import { featuredPreview } from "@/lib/storage/featured-quality";
import { automationFixture } from "./automation-fixture.mjs";

const article = { website_id: "ar", id: "a", origin: "automated", status: "in_review" };
const image = {
  id: "one",
  website_id: "ar",
  article_id: "a",
  role: "featured",
  storage_path: "ar/a/a.jpg",
  image_identity: "file:abc",
};
const context = {
  article,
  website: { ai_model: "test" },
  draft: { title: "نادي المدينة يستبعد استعادة اللاعب في يناير" },
  story: { image_url: "https://news.test/player.jpg", url: "https://news.test/report", title: "Player on loan" },
  sources: [],
  job: { state: { verification: { requires_photo: true } } },
  db: { rpc: async () => ({ data: false }) },
};
const photo = (width, height) =>
  sharp({ create: { width, height, channels: 3, background: "blue" } })
    .jpeg()
    .toBuffer();

test("an undersized saved file reports both problems for exact and reframed bilingual copies", async () => {
  const small = { ...image, size_ok: false, hashes: ["a".repeat(36)] };
  const other = { ...small, id: "two", website_id: "en", article_id: "b" };
  const db = automationFixture({ article_images: [image, other], featured_image_index: [small, other] });
  assert.match(await featuredImageProblem(db, article, image), /1200×675.*reused/);
  other.image_identity = "file:other";
  assert.match(await featuredImageProblem(db, article, image), /1200×675.*similar/);
});

test("a photo-only article can use a source but cannot generate a substitute or skip budget waits", async () => {
  assert.ok(responseSchema(verificationSchema).required.includes("requires_photo"));
  const deps = { generate: assert.fail, screen: assert.fail, download: assert.fail };
  for (const state of [
    {},
    { illustration_retry: true },
    { pending_illustration: { storage_path: "ar/a/pending.jpg" } },
  ]) {
    const result = await pickImage(
      { ...context, story: {}, job: { state: { ...context.job.state, ...state } } },
      assert.fail,
      deps,
    );
    assert.equal(result.image, null);
    assert.match(result.warnings[0], /authentic/);
    assert.ok(!result.retry && !result.fallback);
  }
  const source = async () => ({ storage_path: "ar/a/real.jpg", source_kind: "press" });
  assert.equal((await pickImage(context, undefined, { ...deps, source })).image.source_kind, "press");
  await assert.rejects(
    pickImage(context, assert.fail, {
      ...deps,
      source: async () => {
        throw Error("Website AI budget would be exceeded");
      },
    }),
    /budget/,
  );
  const rejected = [{ identity: "file:bad", hashes: [] }];
  const refusal = await pickImage(context, assert.fail, {
    ...deps,
    source: async () => {
      throw Object.assign(Error("Bad source"), { rejected });
    },
  });
  assert.deepEqual(refusal.rejected, rejected);
  assert.ok(!refusal.fallback && !refusal.retry);
});

test("legacy replacements retain rejected fingerprints and a photo requirement overrides a generated selection", async () => {
  const bytes = await photo(1280, 720);
  const ctx = { ...context, job: { state: {} } };
  const result = await pickImage(ctx, assert.fail, {
    source: () =>
      selectSourceImage(ctx, [{ pageUrl: ctx.story.url, url: ctx.story.image_url }], {
        download: async () => bytes,
        used: async () => false,
        similar: async () => new Set(),
        generate: async (_db, _job, _worker, request) => {
          assert.match(request.prompt, /Player on loan/);
          return { choice: 0, requires_photo: true };
        },
      }),
    generate: assert.fail,
  });
  assert.equal(result.rejected.length, 1);
  assert.equal(result.image, null);
  assert.ok(!result.fallback);
  const preview = await featuredPreview(bytes);
  const verdict = { choice: 1, requires_photo: true };
  await assert.rejects(
    screenPhotos(ctx, [{ preview, source_kind: "ai_generated" }], async () => verdict),
    { requiresPhoto: true },
  );
  assert.match(screeningProblem(verdict, "ai_generated"), /authentic/);
  assert.equal(screeningProblem(verdict, "press"), null);
});

test("5:4 loses almost 30% of its area in the wide frame and is excluded from automatic selection", async () => {
  assert.equal(Math.round(100 * wideCropLoss(1200 / 960)), 30);
  assert.equal(wideCropLoss(16 / 9), 0);
  const tight = await photo(1200, 960);
  await assert.rejects(featuredPreview(tight), /landscape/);
  assert.ok(await featuredPreview(tight, { automatic: false }));
  assert.ok(await featuredPreview(await photo(1200, 900)));
  for (const [w, h] of [
    [1200, 630],
    [850, 565],
    [920, 550],
    [1000, 667],
    [960, 538],
    [1165, 703],
  ]) {
    await assert.rejects(featuredPreview(await photo(w, h), { automatic: false }), /1200×675/);
  }
});

test("saved checks scope downloads, exclude private fields and mirror both ends of the focal slider", async () => {
  for (const storage_path of ["en/a/a.jpg", "ar/b/a.jpg", "ar/a/../a.jpg"]) {
    await assert.rejects(readFeaturedFile(null, { ...image, storage_path }, assert.fail), /Invalid/);
  }
  const preview = (
    await sharp(
      Buffer.from(
        '<svg width="448" height="224"><rect width="224" height="224" fill="red"/><rect x="224" width="224" height="224" fill="blue"/></svg>',
      ),
    )
      .jpeg()
      .toBuffer()
  ).toString("base64");
  for (const focal_x of [0, 100]) {
    const request = await photoScreenRequest(context, [{ ...image, preview, focal_x, source_kind: "ai_generated" }]);
    assert.doesNotMatch(request.prompt, /ar\/a\/a.jpg|file:abc/);
    assert.match(request.prompt, /ai_generated/);
    assert.match(screeningProblem(request.schema.parse({ choice: 0, issue: "framing" })), /wider/);
    const [r, , b] = await sharp(Buffer.from(request.previews[0], "base64"))
      .extract({ left: 350, top: 300, width: 1, height: 1 })
      .raw()
      .toBuffer();
    assert.ok(focal_x ? b > 240 && r < 10 : r > 240 && b < 10);
  }
});
