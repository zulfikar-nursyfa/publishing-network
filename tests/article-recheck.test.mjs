import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { reviewReasons } from "@/lib/automation/auto-publish";
import { checkVerification, copiedPassages, copiedWarning } from "@/lib/automation/draft-checks";
import {
  draftReviewNote,
  failedRecheckWarnings,
  outletCount,
  recheckedWarnings,
  RECHECK_STEPS,
} from "@/lib/automation/drafting/recheck";
import { promptData } from "@/lib/automation/drafting/write";
import { pastedPage, unreadSource } from "@/lib/automation/unread-source";

const previous = [
  "No official source and only one outlet supports the story",
  "AI verification did not pass",
  "Verification: Relative date ambiguity",
  "Unsupported claim: Record exhibitors",
  "Re-check could not read https://old.example.test/page: HTTP 403",
  "Figures not found in the sources (check each one): 33",
  "The draft has no category; choose one before publishing",
  "AI image not generated: Network AI budget would be exceeded",
];

test("a re-check replaces verification warnings and drops problems the edits fixed", () => {
  const fresh = ["Verification: The excerpt overstates the outcome"];
  assert.deepEqual(recheckedWarnings(previous, fresh, { hasCategory: true, hasImage: true }), [
    "No official source and only one outlet supports the story",
    ...fresh,
  ]);
});

test("a revised body sentence shows only the latest finding until a clean check clears it", () => {
  const prior = ["Unsupported claim: [body] The route opened in May."];
  const text = "The route is planned for June.";
  const verification = {
    passed: false,
    issues: [],
    checked_claims: [{ sentence: 1, supported: false, note: "No month was announced." }],
  };
  const fresh = checkVerification(verification, [], [], [{ field: "body", text }]);
  const warnings = recheckedWarnings(prior, fresh, {});
  assert.deepEqual(warnings, [`Unsupported claim: [body] ${text} (No month was announced.)`]);
  assert.deepEqual(recheckedWarnings(warnings, [], {}), []);
});

test("unfixed category and image problems stay, and a clean re-check clears verification", () => {
  assert.deepEqual(recheckedWarnings(previous, [], { hasCategory: false, hasImage: false }), [
    "No official source and only one outlet supports the story",
    "The draft has no category; choose one before publishing",
    "AI image not generated: Network AI budget would be exceeded",
  ]);
  assert.deepEqual(recheckedWarnings(undefined, [], { hasCategory: false, hasImage: false }), []);
});

test("the rewritten review note matches the one complete_draft_job writes", () => {
  const sql = readFileSync(new URL("../supabase/migrations/30_draft_images.sql", import.meta.url), "utf8");
  const prefix = draftReviewNote([]);
  assert.ok(sql.includes(`'${prefix}'`));
  assert.equal(draftReviewNote(["One", "Two"]), `${prefix}\n\nCheck these warnings:\n- One\n- Two`);
});

test("a re-check reading two outlets clears the single-source warning (PM review 19 Nov)", () => {
  const warnings = ["Sensitive or consequential story without a second independent source"];
  const pages = [{ url: "https://www.thenationalnews.com/a" }, { url: "https://wam.ae/b" }];
  assert.equal(outletCount(pages), 2);
  assert.deepEqual(recheckedWarnings(warnings, [], { hasCategory: true, hasImage: true, outlets: 2 }), []);
  assert.deepEqual(recheckedWarnings(warnings, [], { hasCategory: true, hasImage: true, outlets: 1 }), warnings);
});

test("a re-check replaces the copied-wording warning with the current draft's (PM review 19 Nov)", () => {
  const page = {
    url: "https://news.example.test/dxb",
    text: "India led the traffic, followed by Saudi Arabia with 1.4 million and the UK with 1.1 million passengers.",
  };
  const old = {
    title: "DXB traffic",
    excerpt: "",
    body: `India led, followed by Saudi Arabia with 1.4 million and the UK with 1.1 million.`,
  };
  const edited = { ...old, body: "India was the largest market. Saudi Arabia and the UK came next." };
  const copied = copiedPassages(old, [page]);
  assert.equal(copied.length, 1);
  assert.deepEqual(copiedPassages(edited, [page]), []);
  assert.deepEqual(recheckedWarnings([copiedWarning(copied)], [], { hasCategory: true, hasImage: true }), []);
});

test("every copied passage is reported in one warning, overlapping runs merged (PM review 23 Nov)", () => {
  const first = "DP World said the new corridor would cut shipping times between the Gulf and Latin American ports";
  const second = "Dominican Republic President Luis Abinader said his country wants to strengthen its role as a bridge";
  const page = { url: "https://news.example.test/dialogue", text: `${first}. Other news follows here. ${second}.` };
  const article = { title: "Dialogue", excerpt: "", body: `${first}, officials said. Separately, ${second}.` };
  const copied = copiedPassages(article, [page]);
  assert.deepEqual(copied, [first, second]);
  assert.equal(copiedWarning(copied), `The draft still repeats source wording ("${first}"; "${second}"); reword it`);
});

function recollect(urls, state, read) {
  const db = {
    from: () => db,
    select: () => db,
    eq: () => db,
    data: urls.map((url) => ({ url })),
  };
  return RECHECK_STEPS.recollect(db, { state }, "worker", { context: { sources: [] }, read });
}

test("when every source fails, each URL can still accept pasted text and old findings remain", async () => {
  const urls = ["https://news.test/a", "https://journal.test/b"];
  const login = {
    url: urls[1],
    title: "University",
    text: "Login Email Password Logging In… Forgot Password",
    image_url: null,
  };
  const prior = ["Verification: Prior finding", "Re-check stopped: old", "Re-check stopped: old"];
  await assert.rejects(
    recollect(urls, { checked_evidence: [login] }, async () => {
      throw new Error("HTTP 403");
    }),
    (error) => {
      assert.match(error.message, /no readable source/);
      const warnings = failedRecheckWarnings(prior, error, error.message);
      assert.deepEqual(warnings.map(unreadSource).filter(Boolean), urls);
      assert.equal(warnings.filter((w) => w.startsWith("Re-check stopped:")).length, 1);
      assert.ok(warnings.includes(prior[0]));
      return true;
    },
  );
});

test("rechecks see revised reports, recover saved evidence on HTTP 403 and preserve pasted text", async () => {
  const urls = ["https://news.test/a", "https://journal.test/b", "https://news.test/c"];
  const evidence = urls.map((url) => ({ url, text: "old report", image_url: null }));
  const pasted = pastedPage(urls[2], "editor copy");
  const result = await recollect(urls, { evidence, checked_evidence: [pasted] }, async (url) => {
    if (url === urls[1]) throw new Error("HTTP 403");
    return { url, text: "new report", published_at: "2026-12-09" };
  });
  assert.equal(result.next, "reverify");
  assert.deepEqual(
    result.state.recheck_evidence.map((p) => p.text),
    ["new report", "old report", "editor copy"],
  );
  assert.match(result.state.recheck_skipped[0], /Used a saved copy/);
});

test("verification cannot mistake the original feed date for the publication of a later edit", () => {
  const context = {
    website: { niche: { name: "Property & Housing" } },
    story: { title: "Older lead", source_published_at: "2026-12-06", created_at: "2026-12-06" },
  };
  const evidence = [{ text: "Sales declined", published_at: "2026-12-09" }];
  const data = JSON.parse(promptData(context, evidence, { verifying: true }));
  assert.equal(data.story, undefined);
  assert.equal(data.evidence[0].published_at, "2026-12-09");
  assert.equal(data.website.niche, "Property & Housing");
  assert.equal(JSON.parse(promptData(context, evidence)).story.published_at, undefined);
});

test("a finished draft that changed subject stays in review even if all its facts passed", () => {
  const verification = {
    passed: true,
    issues: [],
    checked_claims: [],
    website_mismatch: "A food recall belongs in Food & Cooking.",
  };
  const warnings = checkVerification(verification);
  assert.match(warnings[0], /website assignment.*Food & Cooking/);
  assert.deepEqual(
    reviewReasons({
      website: { automation_mode: "automatic" },
      category: { auto_publish_allowed: true },
      state: { research: { corroboration: { met: true } }, warnings, verification },
    }),
    ["it has reviewer warnings"],
  );
  assert.deepEqual(recheckedWarnings(warnings, [], {}), []);
});
