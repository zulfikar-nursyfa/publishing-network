import test from "node:test";
import assert from "node:assert/strict";
import { collectEvidence } from "@/lib/automation/evidence";
import {
  checkResearch,
  checkDraft,
  distinctWarnings,
  draftSentences,
  checkVerification,
} from "@/lib/automation/draft-checks";
import { screenPrompt, imagePrompt } from "@/lib/automation/drafting/prompts";
import { recentCoverage } from "@/lib/automation/drafting/coverage";
import { outletCount } from "@/lib/automation/publishers";
import { datesIn, addedActions } from "@/lib/automation/text-checks";

test("subdomains, shared source names and public suffixes count independent publishers conservatively", () => {
  const pages = [
    { url: "https://health.example.co.uk/news", publisher: "Health Journal" },
    { url: "https://www.example.co.uk/study" },
    { url: "https://second.org/press", publisher: " HEALTH JOURNAL " },
    { url: "https://independent.co.uk/research" },
  ];
  assert.equal(outletCount(pages), 2);
  assert.equal(outletCount([{ url: "https://news.example.com" }, { url: "https://research.example.com" }]), 1);
});

test("listing a second site without matching evidence cannot satisfy the Health gate", () => {
  const a = "https://press.example.org/a",
    b = "https://college.edu/b";
  const text = "The report covers vaccination guidance for the season.";
  const pages = [a, b].map((url) => ({ url, text }));
  const research = {
    claims: [{ claim: text, source_urls: [a, b], evidence: [{ url: a, quote: text }] }],
    sensitive: true,
    unresolved: [],
  };
  assert.throws(
    () => checkResearch(research, pages, ["sensitive_second_source"], { verifyEachSource: true }),
    /second independent/,
  );
  research.claims[0].evidence.push({ url: b, quote: text });
  assert.equal(checkResearch(research, pages, [], { verifyEachSource: true }).research.corroboration.met, true);
});

test("the trial registry API keeps the study URL and separates reporting dates from registration", async () => {
  const id = "NCT01234567";
  const response = {
    protocolSection: {
      identificationModule: { nctId: id, briefTitle: "Example study" },
      descriptionModule: { briefSummary: "A study of a defined group." },
      statusModule: { lastUpdatePostDateStruct: { date: "2026-03-10" } },
    },
  };
  const requestImpl = async (url) => {
    if (url.pathname === "/robots.txt") return { status: 404, body: "" };
    assert.equal(url.href, "https://clinicaltrials.gov/api/v2/studies/" + id);
    return { status: 200, body: JSON.stringify(response) };
  };
  const page = await collectEvidence("https://clinicaltrials.gov/ct2/show/" + id, [], { requestImpl });
  assert.equal(page.url, "https://clinicaltrials.gov/study/" + id);
  assert.equal(page.published_at, null);
  assert.match(page.text, /Registry last updated/);
  assert.equal(page.primary, false);
  response.protocolSection.identificationModule.nctId = "NCT00000000";
  await assert.rejects(collectEvidence(page.url, [], { requestImpl }), /mismatched/);
  await assert.rejects(
    collectEvidence(page.url, [], {
      requestImpl: async () => ({ status: 200, body: "User-agent: *\nDisallow: /api/" }),
    }),
    /robots/,
  );
});

test("Arabic dates, research initials and descriptive uses of action words", () => {
  assert.equal(datesIn("١٤ من كانون الأول ٢٠٢٦", false)[0].key, datesIn("14 December 2026", false)[0].key);
  assert.equal(draftSentences({ body: "Prof. J. A. Williams led the study. It ended in May." }).length, 2);
  assert.equal(draftSentences({ body: "تحدث د. أحمد عن البلد. وبدأ اللقاء." }).length, 2);
  assert.deepEqual(
    addedActions({ body: "A complete blood count and a secure portal. The group approved a plan." }, [
      { text: "A plan" },
    ]),
    ["approved"],
  );
});

test("a repeated opening headline is removed before checks, leaving the body intact", () => {
  const title = "One short source headline",
    body = Array.from({ length: 220 }, (_, i) => "word" + i).join(" ");
  const page = { url: "https://test.org/report", text: "Short evidence", title };
  const draft = {
    title: "A different article headline",
    body: title + "\n\n" + body,
    slug: "new",
    source_urls: [page.url],
    tags: [],
    seo_title: "",
    meta_description: "",
    focus_keyword: "",
  };
  const result = checkDraft(draft, { claims: [{ source_urls: [page.url] }] }, [page], [], "en");
  assert.equal(result.draft.body, body);
});

test("Health drafts retain the researched official source and independent support even when the writer omits one", () => {
  const a = "https://agency.gov/news/1",
    b = "https://research.edu/paper";
  const evidence = [
    { url: a, primary: true, text: "Agency" },
    { url: b, text: "Study" },
  ];
  const draft = {
    title: "A study",
    body: Array.from({ length: 220 }, (_, i) => "word" + i).join(" "),
    slug: "study",
    source_urls: [b],
    tags: [],
    seo_title: "",
    meta_description: "",
    focus_keyword: "",
  };
  const result = checkDraft(draft, { claims: [{ source_urls: [b, a] }] }, evidence, [], "en", [], false, "health");
  assert.deepEqual(result.draft.source_urls, [a, b]);
  assert.throws(
    () => checkDraft(draft, { claims: [{ source_urls: [b] }] }, evidence, [], "en", [], false, "health"),
    /second independent/,
  );
});

test("the generic failure disappears only if details remain, strict checks still block", () => {
  const failed = "AI verification did not pass",
    detail = "Unsupported claim: Wrong date";
  assert.deepEqual(
    distinctWarnings([failed, "Verification: Wrong date", detail, detail, "Verification: Missing authority"]),
    [detail, "Verification: Missing authority"],
  );
  assert.deepEqual(distinctWarnings([failed, "Unrelated"]), [failed, "Unrelated"]);
  assert.throws(
    () => checkVerification({ passed: false, issues: ["Wrong date"], checked_claims: [] }, ["verification_failed"]),
    /did not pass/,
  );
});

test("screening receives bounded site coverage, and an explicit medical specialty rule", () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ title: "Title " + i, created_at: String(100 + i) }));
  rows.push({ title: "Keep private", created_at: "999", private: true });
  const titles = recentCoverage(rows);
  assert.equal(titles.length, 30);
  assert.equal(titles[0], "Title 39");
  assert.match(screenPrompt({ niche: { network: { kind: "health" } } }, "", [], [], titles), /vaccination policy/);
  assert.doesNotMatch(imagePrompt({ title: "Vitiligo" }, "health"), /a family at home/);
});
