import assert from "node:assert/strict";
import { test } from "node:test";
import { collectStep } from "@/lib/automation/drafting/collect";
import { PermanentJob } from "@/lib/automation/drafting/errors";
import { collectEvidence } from "@/lib/automation/evidence";

test("with nothing readable, collect searches once more away from those sites, then stops", async () => {
  // Plain http pages are refused before any request, so this runs offline.
  const context = { sources: [], story: { source_published_at: "2026-11-16T00:00:00Z" } };
  const retry = await collectStep({ state: { searched: true, candidate_urls: ["http://blocked.example/a"] } }, context);
  assert.equal(retry.searched, false);
  assert.equal(retry.coverage_retried, true);
  assert.deepEqual(retry.unreadable_hosts, ["blocked.example"]);
  await assert.rejects(collectStep({ state: { ...retry, searched: true } }, context), PermanentJob);
});

const page = (url, published_at) => ({ url, published_at, primary: false, text: "Readable text." });
const reader = (dates) => async (url) => page(url, dates[url]);
const story = { url: "https://site.example/story", source_published_at: "2026-11-23T13:30:00Z" };
const job = { state: { searched: true, candidate_urls: [story.url, "https://other.example/a"] } };

test("an old story page stops the job at once, without another search", async () => {
  const read = reader({ [story.url]: "2025-09-10T00:00:00Z", "https://other.example/a": "2026-11-23T00:00:00Z" });
  await assert.rejects(collectStep(job, { sources: [], story }, { read }), (error) => {
    assert.ok(error instanceof PermanentJob);
    assert.match(
      error.message,
      /first published on 2025-09-10, more than 3 days before the feed listed it on 2026-11-23/,
    );
    return true;
  });
});

test("the niche's coverage window decides how old a supporting page may be", async () => {
  const read = reader({ [story.url]: "2026-11-23T10:00:00Z", "https://other.example/a": "2026-11-17T00:00:00Z" });
  const narrow = await collectStep(job, { sources: [], story }, { read });
  assert.deepEqual(
    narrow.evidence.map((p) => p.url),
    [story.url],
  );
  assert.match(narrow.skipped_pages[0].reason, /Published 2026-11-17, before this story/);

  const website = { niche: { coverage_window_days: 7 } };
  const wide = await collectStep(job, { sources: [], story, website }, { read });
  assert.deepEqual(
    wide.evidence.map((p) => p.url),
    [story.url, "https://other.example/a"],
  );
});

test("a page without date metadata is dated by its URL (PM review 2 Dec)", async () => {
  const old = "https://agency.example/me/en/newsroom/2022/01/agency-wins-pitch.html";
  const recent = "https://agency.example/news/2026/11/agency-retains-account/";
  const state = await collectStep(
    { state: { searched: true, candidate_urls: [old, recent] } },
    { sources: [], story },
    { read: reader({}) },
  );
  assert.deepEqual(
    state.evidence.map((p) => p.url),
    [recent],
  );
  assert.match(state.skipped_pages[0].reason, /Published 2022\/01, before this story/);
});

test("the same article with tracking parameters counts once", async () => {
  const tracked = `${story.url}?utm_source=RSS&utm_medium=feed`;
  const read = async (url) => page(url, "2026-11-23T10:00:00Z");
  const state = await collectStep(
    { state: { searched: true, candidate_urls: [tracked, story.url] } },
    { sources: [], story },
    { read },
  );
  assert.equal(state.evidence.length, 1);
});

test("a refused page is recorded, and avoided next search, by the publisher's address", async () => {
  const redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc";
  const read = async () => {
    throw Object.assign(new Error("Page returned HTTP 202"), { url: "https://www.blocked.example/a" });
  };
  const retry = await collectStep(
    { state: { searched: true, candidate_urls: [redirect] } },
    { sources: [], story },
    { read },
  );
  assert.deepEqual(retry.skipped_pages, [{ url: "https://www.blocked.example/a", reason: "Page returned HTTP 202" }]);
  assert.deepEqual(retry.unreadable_hosts, ["blocked.example"]);
});

test("fallback filters blocked publishers from direct results and stops redirects before reaching them", async () => {
  const redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/repeated";
  const blocked = "https://www.blocked.example/repeated";
  const blockedSubdomain = "https://news.blocked.example/repeated";
  const other = "https://notblocked.example/new-story";
  const requests = [];
  const requestImpl = async (url) => {
    requests.push(url.href);
    if (url.href === redirect) return { status: 302, headers: { location: blockedSubdomain } };
    if (url.pathname === "/robots.txt") return { status: 404 };
    assert.equal(url.href, other);
    return {
      status: 200,
      headers: { "content-type": "text/html" },
      body: `<p>${"Readable story text. ".repeat(30)}</p>`,
    };
  };
  const read = (url, sources, options) => collectEvidence(url, sources, { ...options, requestImpl });
  const fallback = {
    searched: true,
    coverage_retried: true,
    unreadable_hosts: ["blocked.example"],
    candidate_urls: [blocked, redirect, other],
    skipped_pages: [{ url: blocked, reason: "Page returned HTTP 403" }],
  };
  const result = await collectStep({ state: fallback }, { sources: [], story }, { read });
  assert.deepEqual(
    result.evidence.map((entry) => entry.url),
    [other],
  );
  assert.deepEqual(requests, [redirect, "https://notblocked.example/robots.txt", other]);
  assert.deepEqual(result.skipped_pages, fallback.skipped_pages);
  await assert.rejects(
    collectStep({ state: { ...fallback, candidate_urls: [blocked, redirect] } }, { sources: [], story }, { read }),
    /the second search found no other sites; first search: Page returned HTTP 403/,
  );
});

test("when the second search finds no other site, the first search's reasons are kept", async () => {
  const state = {
    searched: true,
    coverage_retried: true,
    candidate_urls: [],
    skipped_pages: [{ url: story.url, reason: "Paywalled" }],
  };
  await assert.rejects(collectStep({ state }, { sources: [], story }), {
    message:
      "No readable coverage found (the second search found no other sites; first search: Paywalled). Add supporting URLs and retry.",
  });
});
