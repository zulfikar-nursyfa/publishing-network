import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { checkExistingCoverage, hasRelatedCoverage, repeatedGuidance } from "@/lib/automation/drafting/coverage";
import { featuredImageProblem } from "@/lib/storage/featured-check";
import { indexFeaturedImages, currentImageCheck } from "@/lib/storage/featured-index";
import { selectSourceImage } from "@/lib/automation/drafting/source-images";
import { automationFixture } from "./automation-fixture.mjs";

const site = { id: "site", language: "en", niche: { network_id: "health-one", network: { kind: "health" } } };
const peer = {
  id: "other",
  website_id: "peer",
  status: "approved",
  private: false,
  websites: { language: "en", niches: { network_id: "health-one" } },
  title: "Study Links Current Smoking to Higher Influenza A Risk in Older Adults",
  story_fingerprint: "same-study",
};

test("Health drafting checks reviewed stories within one network and language without leaking a peer title", async () => {
  const db = automationFixture({ articles: [peer] });
  const lead = { title: "An entirely rewritten headline", fingerprint: "same-study" };
  for (const status of ["approved", "in_review", "published"]) {
    db.tables.articles = [{ ...peer, status }];
    await assert.rejects(checkExistingCoverage(db, site, lead), { message: "This story already has an article." });
    await assert.rejects(checkExistingCoverage(db, site, { title: peer.title }), /already has an article/);
  }
  assert.deepEqual(await checkExistingCoverage(db, { ...site, language: "ar" }, lead), []);
  assert.deepEqual(
    await checkExistingCoverage(db, { ...site, niche: { ...site.niche, network_id: "health-two" } }, lead),
    [],
  );
  assert.deepEqual(await checkExistingCoverage(db, { ...site, niche: { network: { kind: "general" } } }, lead), []);
  db.tables.articles = [
    { ...peer, private: true },
    { ...peer, status: "rejected" },
    { ...peer, status: "draft" },
  ];
  assert.deepEqual(await checkExistingCoverage(db, site, lead), []);
});

test("existing approved Health articles get a warning without matching themselves or changing their status", async () => {
  const current = { ...peer, id: "self", website_id: site.id, origin: "automated" };
  const db = automationFixture({ articles: [current] });
  assert.equal(await hasRelatedCoverage(db, site, current, []), false);
  db.tables.articles.push(peer);
  assert.equal(await hasRelatedCoverage(db, site, current, []), true);
  assert.equal(await hasRelatedCoverage(db, site, { ...current, copied_from: "original" }, []), false);
  assert.equal(current.status, "approved");
});

test("older related headlines remain in the 30-title research comparison for reworded stories", async () => {
  const articles = Array.from({ length: 40 }, (_, i) => ({
    ...peer,
    title: "Unrelated topic " + i,
    created_at: "2026-12-17",
  }));
  const titles = await checkExistingCoverage(automationFixture({ articles: [...articles, peer] }), site, {
    title: "Influenza A in older people linked to smoking",
  });
  assert.equal(titles.length, 30);
  assert.equal(titles[0], peer.title);
});

test("a vaccine list can describe the same respiratory guidance but a new season is distinct", () => {
  const source_urls = ["https://issuer.test/news", "https://papers.test/paper"];
  const prior = {
    title: "ACP Endorses 2026–2027 Respiratory Vaccine Guidance",
    article_sources: source_urls.map((url) => ({ url })),
  };
  const title = "ACP Issues 2026–2027 Guidance on Flu, RSV, and COVID-19 Shots";
  assert(repeatedGuidance({ title, source_urls }, prior));
  assert(!repeatedGuidance({ title: title.replace("2026–2027", "2027–2028"), source_urls }, prior));
});

const article = { id: "a", website_id: "w", origin: "automated", status: "approved" };
const image = {
  id: "i",
  article_id: "a",
  website_id: "w",
  storage_path: "w/a/1.jpg",
  image_identity: "file:abc",
  role: "featured",
};
const hashes = ["a".repeat(36)];
const indexed = { ...image, hashes, size_ok: true };

test("approved originals require an image, manual and syndicated articles may omit one", async () => {
  assert.match(await featuredImageProblem(null, article, null), /Add a featured/);
  assert.equal(await featuredImageProblem(null, { ...article, origin: "manual" }, null), null);
  assert.equal(await featuredImageProblem(null, { ...article, copied_from: "original" }, null), null);
});
test("old approvals catch exact and visual reuse on either site, excluding their own file and inline copies", async () => {
  const db = automationFixture({
    article_images: [image, { ...image, role: "inline", article_id: "b" }],
    featured_image_index: [indexed],
  });
  assert.equal(await featuredImageProblem(db, article, image), null);
  for (const website_id of ["w", "other"]) {
    db.tables.article_images.push({ ...image, website_id, article_id: "b" });
    assert.match(await featuredImageProblem(db, article, image), /reused/);
    db.tables.article_images.pop();
    db.tables.featured_image_index.push({
      ...indexed,
      id: "i2",
      website_id,
      article_id: "b",
      hashes: ["b" + "a".repeat(35)],
    });
    assert.match(await featuredImageProblem(db, article, image), /similar/);
    db.tables.featured_image_index.pop();
  }
  db.tables.featured_image_index = [{ ...indexed, size_ok: false }];
  assert.match(await featuredImageProblem(db, article, image), /1200×675/);
  await assert.rejects(featuredImageProblem(db, article, { ...image, storage_path: "changed" }), /verify/);
});
const photo = (width, height) =>
  sharp({ create: { width, height, channels: 3, background: "orange" } })
    .jpeg()
    .toBuffer();
test("an approved file without an index entry is measured on demand, and broken objects defer without blocking the batch", async () => {
  const pending = { ...image, needs_check: true, hashes: null };
  const db = automationFixture({
    featured_image_index: [pending, { ...pending, id: "bad", website_id: "z", storage_path: "z/a/unavailable.jpg" }],
    featured_image_checks: [],
  });
  const download = async (_, path) => {
    if (path !== image.storage_path) throw Error("Missing file");
    return { bytes: await photo(150, 150) };
  };
  assert.equal((await currentImageCheck(db, article, image, download)).size_ok, false);
  assert.deepEqual(await indexFeaturedImages(db, download), { checked: 1, deferred: 1 });
  const rows = db.tables.featured_image_checks;
  assert.equal(rows.find((row) => row.image_id === "i").size_ok, false);
  assert(Date.parse(rows.find((row) => row.image_id === "bad").retry_after) > Date.now());
});
test("a visually reused file leaves the unique alternative available to the screening call", async () => {
  const picked = await selectSourceImage(
    { website: { ai_model: "test" }, draft: { title: "Example" } },
    [{ url: "duplicate" }, { url: "alternative" }],
    {
      download: (url) => photo(url === "duplicate" ? 1200 : 1300, 675),
      used: async () => false,
      similar: async (_db, _article, items) => new Set([items[0]]),
      generate: async (_db, _job, _worker, { previews }) => {
        assert.equal(previews.length, 1);
        return { choice: 1 };
      },
    },
  );
  assert.equal(picked.candidate.url, "alternative");
});
