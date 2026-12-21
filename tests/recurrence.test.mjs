import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { approvalProblem } from "@/lib/automation/approval";
import { collectEvidence, isListing, articleHtml, plainEvidence } from "@/lib/automation/evidence";
import { collectStep, needsCorroboration, sameReport } from "@/lib/automation/drafting/collect";
import { checkAngle, requestCorrection } from "@/lib/automation/drafting/editorial";
import { repeatedGuidance } from "@/lib/automation/drafting/coverage";
import { duplicateToReplace } from "@/lib/automation/drafting/replacement";
import { checkVerification, corroboration } from "@/lib/automation/draft-checks";
import {
  addedActions,
  addedSuperlatives,
  droppedFormat,
  medicalReviewClaims,
  unsourcedDates,
  unsourcedFigures,
} from "@/lib/automation/text-checks";
import { outletCount } from "@/lib/automation/publishers";
import { visualHashes, visuallySimilar, hasVisualMatch } from "@/lib/storage/visual-match";

test("news needs a recent event in its quoted source in English or Arabic", () => {
  const now = Date.parse("2026-12-17T12:00:00Z");
  const assess = (quote, fields = {}, source = {}) =>
    checkAngle(
      { kind: "news", source: 1, date: "2026-12-17", quote, ...fields },
      [{ text: quote, published_at: "2026-12-17T01:00:00Z", ...source }],
      {},
      now,
    );
  assess("The agency voted today.");
  assert.throws(() => assess("Updated: December 17, 2026"), /timestamp/);
  assert.throws(() => assess("2026-12-17"), /timestamp/);
  assess("أعلنت اللجنة القرار في ١٧ ديسمبر ٢٠٢٦");
  assess("The vote was held on December 17, 2026.");
  assess("Understanding a chronic illness", { kind: "education", date: null, source: null });
  for (const kind of ["stale", "premature", "off_topic", "promotional"])
    assert.throws(() => assess("Today", { kind }), /Unsuitable/);
  for (const text of [
    "The doctor explained the findings.",
    "The minister spoke last Thursday.",
    "The agency voted on December 17, 2025.",
  ])
    assert.throws(() => assess(text), /page date/);
  assert.throws(() => assess("Voted today.", {}, { text: "Unrelated" }), /supported event/);
  assert.throws(() => assess("Voted today.", {}, { background: true }), /supported event/);
  assert.throws(() => assess("Voted today.", {}, { registry_url: "https://clinicaltrials.gov/" }), /supported event/);
  for (const date of ["2026-11-10", "2026-12-18", "2026-02-30", null])
    assert.throws(() => assess("Voted today.", { date }), /supported event/);
});
test("one corrective draft retains research warnings and must be verified again", () => {
  const state = {
    draft: { title: "Example" },
    sources: [1],
    verification: { passed: false },
    warnings: ["Medicine or dose instructions"],
    research_warnings: ["Unresolved uncertainty"],
  };
  assert.equal(requestCorrection(state, ["Unsupported claim: example"]), true);
  assert.match(state.correction, /dose instructions/);
  assert.match(state.correction, /Unsupported claim/);
  assert.deepEqual(state.warnings, ["Unresolved uncertainty"]);
  assert(!state.verification && !state.draft && !state.sources);
  state.draft = { title: "second" };
  assert.equal(requestCorrection(state, ["Unsupported claim: other"]), false);
  assert.equal(requestCorrection({ draft: {} }, ["Registry unavailable. Check the record"]), false);
  const research = { corroboration: { met: true }, editorial: { missing_original: true } };
  assert(needsCorroboration({ research }));
  assert(!needsCorroboration({ research, corroboration_searched: true }));
});
test("reworded seasonal guidance needs matching sources and season", () => {
  const lead = {
    title: "US respiratory vaccination guidelines for 2026–27",
    source_urls: ["https://a.org/news?a=1&utm_source=example", "https://b.org/study"],
  };
  const article = {
    title: "من تشملهم توصيات اللقاحات التنفسية الأمريكية لموسم ٢٠٢٦-٢٠٢٧؟",
    article_sources: [{ url: "https://a.org/news?a=1" }, { url: "https://b.org/study" }],
  };
  assert(repeatedGuidance(lead, article));
  assert(!repeatedGuidance({ ...lead, title: lead.title.replace("2026–27", "2027–28") }, article));
  assert(!repeatedGuidance({ ...lead, source_urls: [...lead.source_urls, "https://c.org/update"] }, article));
  assert(!repeatedGuidance({ ...lead, source_urls: [lead.source_urls[0]] }, article));
});
test("exclude listing pages, syndicated copies and long Read more cards", async () => {
  const url = "https://pub.test/story";
  const copy = Array.from({ length: 90 }, (_, i) => "word" + i).join(" ");
  assert(isListing("https://pub.test/authors/doctor"));
  assert(isListing("https://pub.test/en/archive/2026"));
  assert(sameReport(copy, "syndicated " + copy));
  const text = plainEvidence(
    articleHtml("<main>Original interview " + copy + "<article>" + copy + " unrelated Read more</article></main>"),
  );
  assert(text.startsWith("Original interview"));
  assert(!text.includes("unrelated"));
  const links = [
    url,
    "https://b.org/report",
    "https://c.org/authors/doctor",
    "https://link.springer.com/article/10.1007/xyz",
  ];
  const result = await collectStep(
    { state: { candidate_urls: links } },
    { story: { url, source_published_at: "2026-12-17" }, sources: [] },
    {
      read: async (u) => ({
        url: u,
        text: u === links[3] ? "Original paper" : copy,
        published_at: u === links[3] ? "2026-10-02" : "2026-12-17",
      }),
    },
  );
  assert.deepEqual(
    result.evidence.map((p) => p.url),
    [url, links[3]],
  );
  assert(result.evidence[1].background);
});
test("a blocked trial API uses a separately attributed matching summary, never a second outlet or official decision", async () => {
  const id = "NCT01234567",
    url = "https://clinicaltrials.gov/study/" + id;
  let record = id;
  const requestImpl = async (u) => {
    if (u.pathname === "/robots.txt") return { status: 200, body: "User-agent: *\nDisallow: /api/" };
    assert.equal(u.href, "https://clinicaltrials.gg/study/" + id);
    return {
      status: 200,
      headers: { "content-type": "text/html" },
      body:
        "<title>" + record + " — Example study</title><article>" + record + " Study data ".repeat(40) + "</article>",
    };
  };
  const page = await collectEvidence(url, [], { requestImpl });
  assert.equal(page.registry_url, url);
  assert.equal(page.primary, false);
  assert.equal(page.published_at, null);
  assert.equal(outletCount([page, { url }]), 1);
  assert(!corroboration({ primary_source_url: page.url, claims: [{ source_urls: [page.url] }] }, [page]).official);
  record = "NCT99999999";
  await assert.rejects(collectEvidence(url, [], { requestImpl }), /Mismatched/);
});
test("a repeated sentence summary disappears, a distinct warning and strict failure remain", () => {
  const v = {
    passed: false,
    issues: ["Sentence 1 adds an unsupported date.", "Sentence 1 misnames the organisation."],
    checked_claims: [{ sentence: 1, supported: false, note: "Unsupported date from the byline." }],
  };
  const sentences = [{ text: "It happened in March." }];
  const warnings = checkVerification(v, [], [], sentences);
  assert.equal(warnings.length, 2);
  assert(warnings.some((w) => w.includes("misnames")));
  assert(warnings.some((w) => w.startsWith("Unsupported claim:")));
  assert.throws(() => checkVerification(v, ["verification_issues"], [], sentences), /Verification/);
});
test("common editorial false alarms do not hide genuine new claims", () => {
  assert.deepEqual(
    addedActions({ body: "The medicine has established applications. The group launched a campaign." }, [
      { text: "Clinical uses." },
    ]),
    ["launched"],
  );
  assert.deepEqual(addedSuperlatives({ body: "Participants were asked to record an activity." }, []), []);
  assert.deepEqual(medicalReviewClaims({ body: "يُنصح بمراجعة الطبيب" }), []);
  assert.deepEqual(droppedFormat({ body: "مسلسل نتفليكس" }, [{ text: "online programme" }]), []);
  assert.deepEqual(
    unsourcedDates({ body: "December 2025" }, [
      { text: "December 17, 2026 Share The decision was taken last December." },
    ]),
    [],
  );
  const source = [{ text: "Mortality halved between 2000 and 2023." }];
  assert.deepEqual(unsourcedFigures({ body: "A 50 percent drop from 2000 to 2023 over a 23-year span." }, source), []);
  assert.deepEqual(unsourcedFigures({ body: "In 2000 and 2023 a 23-year-old took part." }, source), ["23"]);
});
test("photographic fingerprints detect a reframed file but skip low detail backgrounds", async () => {
  const svg =
    '<svg width="1200" height="720" xmlns="http://www.w3.org/2000/svg"><rect width="1200" height="720" fill="white"/>' +
    Array.from(
      { length: 35 },
      (_, i) => '<circle cx="' + (300 + ((i * 213) % 600)) + '" cy="' + ((i * 97) % 720) + '" r="' + (15 + i) + '"/>',
    ).join("") +
    "</svg>";
  const file = await sharp(Buffer.from(svg)).jpeg().toBuffer();
  const hashes = await visualHashes(file);
  const framed = await visualHashes(
    await sharp(file)
      .extend({ top: 37, left: 37, right: 37, bottom: 37, background: "white" })
      .jpeg({ quality: 80 })
      .toBuffer(),
  );
  assert(hashes.length && visuallySimilar(hashes, framed));
  assert(!visuallySimilar(hashes, ["0".repeat(36)]));
  assert.deepEqual(
    await visualHashes(
      await sharp({ create: { width: 400, height: 400, channels: 3, background: "white" } })
        .png()
        .toBuffer(),
    ),
    [],
  );
});
function mockDb(records) {
  return {
    from(table) {
      const chain = {
        select: () => chain,
        eq: () => chain,
        neq: () => chain,
        not: () => chain,
        order: () => chain,
        is: () => chain,
        maybeSingle: async () => ({ data: records[table] }),
        range: async () => ({ data: records[table] }),
        limit: async () => ({ data: records.matches }),
      };
      return chain;
    },
  };
}
test("visual matching checks the index of currently attached files", async () => {
  const hashes = ["1".repeat(36)],
    records = { featured_image_index: [] };
  assert(!(await hasVisualMatch(mockDb(records), { id: "a" }, hashes)));
  records.featured_image_index.push({ hashes });
  assert(await hasVisualMatch(mockDb(records), { id: "a" }, hashes));
});
test("approval requires review of unresolved claims and checks the current saved text", async () => {
  const article = {
    origin: "automated",
    website_id: "s",
    id: "a",
    category_id: "c",
    body: "<p>Take <strong>40 mg</strong> daily.</p>",
  };
  const records = { categories: { id: "c" }, article_images: { id: "i", image_identity: "file:x" }, matches: [] };
  const db = mockDb(records);
  assert.match(await approvalProblem(db, article), /Medicine or dose instructions/);
  article.body = "Updated article";
  records.jobs = { warnings: ["Unsupported claim: an invented date"] };
  assert.match(await approvalProblem(db, article), /review note/);
  assert.equal(await approvalProblem(db, article, "Checked with the original transcript."), null);
  records.jobs.warnings = ["Actions not found in the sources"];
  assert.equal(await approvalProblem(db, article), null);
  article.body = "The match will take place on 19 December 2000.";
  assert.match(await approvalProblem(db, article, "A note cannot refresh the date."), /Upcoming event/);
});
test("automated approval requires a category and distinct image and rechecks respect protected and human edits", async () => {
  const a = { origin: "automated", status: "in_review", id: "a", website_id: "site", category_id: "c" };
  const image = { id: "i", image_identity: "file:x", created_at: "now", updated_at: "now" };
  const records = { categories: { id: "c" }, article_images: null, matches: [] };
  const db = mockDb(records);
  assert.match(await approvalProblem(db, { ...a, category_id: null }), /category/);
  assert.match(await approvalProblem(db, a), /featured image/);
  assert.equal(await approvalProblem(db, { ...a, origin: "manual" }), null);
  records.article_images = image;
  assert.equal(await approvalProblem(db, a), null);
  records.matches = [{ id: "previous" }];
  assert.match(await approvalProblem(db, a), /reused/);
  assert.deepEqual(await duplicateToReplace(db, a, image), { id: "i", updated_at: "now" });
  for (const fields of [
    { status: "approved" },
    { status: "published" },
    { published_at: "yesterday" },
    { private: true },
    { wp_post_id: 123 },
    { human_edited_at: "today" },
  ])
    assert.equal(await duplicateToReplace(db, { ...a, ...fields }, image), null);
  for (const fields of [{ updated_at: "later" }, { created_by: "user" }, { focal_x: 0 }, { wp_media_id: 1 }])
    assert.equal(await duplicateToReplace(db, a, { ...image, ...fields }), null);
});

test("legacy image backfill requires the job's original file and no editor actions", async () => {
  const article = { id: "a", website_id: "site", status: "in_review", origin: "automated" };
  const image = {
    id: "i",
    image_identity: "file:x",
    storage_path: "original",
    created_at: "then",
    updated_at: "backfilled",
  };
  const state = { images: [{ role: "featured", storage_path: "original" }] };
  let edited = false;
  const db = {
    from: (table) => {
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        neq: () => q,
        maybeSingle: async () => ({ data: { hashes: [], size_ok: true } }),
        limit: async () => ({ data: table === "audit_log" && !edited ? [] : [{ id: "x" }] }),
      };
      return q;
    },
  };
  assert.equal(await duplicateToReplace(db, article, { ...image, storage_path: "new" }, state), null);
  assert.equal((await duplicateToReplace(db, article, image, state)).id, "i");
  edited = true;
  assert.equal(await duplicateToReplace(db, article, image, state), null);
});
