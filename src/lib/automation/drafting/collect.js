import "server-only";
import { imageMode } from "@/lib/images/providers";
import { groundingResults } from "@/lib/ai/gemini";
import { generateForJob } from "@/lib/ai/usage";
import {
  collectEvidence,
  ExcludedPublisher,
  hostOf,
  isExcludedPublisher,
  isFetchableUrl,
  isListing,
  isSectionPage,
  pageKey,
  SEARCH_REDIRECT_HOST,
} from "../evidence";
import { storyTime } from "./context";
import { PermanentJob } from "./errors";
import { corroborationPrompt, searchPrompt } from "./prompts";

// Near-verbatim copies across different domains do not independently corroborate a story.
export function sameReport(a, b) {
  const shingles = (text) => {
    const tokens = (text ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const parts = new Set();
    for (let i = 0; i + 6 <= tokens.length; i++) parts.add(tokens.slice(i, i + 6).join(" "));
    return parts;
  };
  const left = shingles(a),
    right = shingles(b);
  const size = Math.min(left.size, right.size);
  return size >= 45 && [...left].filter((x) => right.has(x)).length >= size * 0.8;
}

const MAX_CANDIDATES = 8;
const MAX_PAGES = 5;
const DAY_MS = 86_400_000;

/** Pages published more days than this before the story are background or a different event. */
export const coverageWindowDays = (website) => website?.niche?.coverage_window_days ?? 3;

/**
 * When a page came out at the latest: its stated date, else the end of the month or day its URL names
 * ("/newsroom/2022/01/…"), else null. A 2022 announcement without date metadata was drafted as news (PM review 2 Dec).
 */
export function latestPublished(page) {
  if (page.published_at) return { time: Date.parse(page.published_at), label: page.published_at.slice(0, 10) };
  const [label, year, month, day] =
    new URL(page.url).pathname.match(/(?<=\/)((?:19|20)\d\d)\/(0[1-9]|1[0-2])(?:\/(0[1-9]|[12]\d|3[01]))?(?=\/)/) ?? [];
  if (!label) return null;
  const end = day ? Date.UTC(year, month - 1, Number(day) + 1) : Date.UTC(year, month);
  return { time: end - 1, label };
}

/** True once research found no official source or second outlet (see corroboration()); asked once per job. */
export function needsCorroboration(state) {
  return (
    (state.research?.corroboration?.met === false || state.research?.editorial?.missing_original === true) &&
    !state.corroboration_searched
  );
}

/** Sends the job back to collect for one search of other outlets; the evidence so far is kept. */
export function startCorroboration(state) {
  state.corroboration_searched = true;
  state.searched = false;
}

/** First collect run: a grounded web search for coverage and the official announcement. */
export async function searchStep(db, job, worker, { context, model, assertControls }) {
  const state = structuredClone(job.state);
  const known = [...new Set((state.evidence ?? []).map((page) => hostOf(page.url)))];
  const excludedHosts = state.unreadable_hosts ?? [];
  // A corroboration pass, or a second search after nothing could be read, looks only at other sites.
  const others = known.length > 0 || Boolean(state.coverage_retried);
  const publishedAt = storyTime(context.story);
  const response = await generateForJob(db, job, worker, {
    model,
    operation: "search",
    search: true,
    assertControls,
    prompt: others
      ? corroborationPrompt(context.story, publishedAt, [...known, ...excludedHosts])
      : searchPrompt(context.story, publishedAt),
  });
  const found = groundingResults(response).urls;
  state.candidate_urls = [...new Set(others ? found : [...(state.pending_urls ?? []), context.story.url, ...found])]
    .filter((url) => isFetchableUrl(url) && !isExcludedPublisher(url, excludedHosts))
    .slice(0, MAX_CANDIDATES);
  state.searched = true;
  return state;
}

/** Second collect run: reads the found pages in parallel, skipping unreadable or outdated ones. */
export async function collectStep(job, context, { read = collectEvidence } = {}) {
  const state = structuredClone(job.state);
  const robots = new Map();
  const excludedHosts = state.unreadable_hosts ?? [];
  const candidates = state.candidate_urls.filter((url) => !isExcludedPublisher(url, excludedHosts));
  const results = await Promise.allSettled(
    candidates.map((url) => read(url, context.sources, { images: imageMode() === "web_test", robots, excludedHosts })),
  );
  const days = coverageWindowDays(context.website);
  const listed = storyTime(context.story);
  const oldest = Date.parse(listed) - days * DAY_MS;

  // An old story page means the feed promoted an older article again: stop before spending on another search.
  const storyPage = results[candidates.indexOf(context.story.url)]?.value;
  const storyDate = storyPage && latestPublished(storyPage);
  if (storyDate && storyDate.time < oldest) {
    throw new PermanentJob(
      `The story page was first published on ${storyDate.label}, more than ${days} days ` +
        `before the feed listed it on ${listed.slice(0, 10)}. It is an older article promoted again, so it was not drafted.`,
    );
  }
  // On a corroboration pass, only sites not already in the evidence count.
  const known = state.evidence ?? [];
  const knownHosts = new Set(known.map((page) => hostOf(page.url)));
  const pages = [];
  const background = [];
  const skipped = [];

  results.forEach((result, index) => {
    if (result.status === "rejected") {
      if (result.reason instanceof ExcludedPublisher) return;
      const { message, retryable, url } = result.reason;
      skipped.push({ url: url ?? candidates[index], reason: message, retryable, unreadable: true });
      return;
    }
    const page = result.value;
    if (pages.some((existing) => pageKey(existing.url) === pageKey(page.url))) return;
    // Teaser lists, not the story: drafts were written from them (PM review 30 Nov: Big Ticket, Surfshark).
    if (isListing(page.url) || (!page.published_at && isSectionPage(page.url))) {
      skipped.push({ url: page.url, reason: "A home or section page, not an article" });
      return;
    }
    if ([...known, ...pages].some((other) => sameReport(other.text, page.text))) {
      skipped.push({ url: page.url, reason: "Repeated or syndicated reporting" });
      return;
    }
    if (knownHosts.has(hostOf(page.url))) {
      skipped.push({ url: page.url, reason: "Same site as the evidence already collected" });
      return;
    }
    const date = latestPublished(page);
    if (date && date.time < oldest) {
      // An older official decision or original study can explain a fresh lead.
      // Never let it rescue a stale lead or displace a fresh page.
      if (
        page.primary ||
        /^(?:pubmed\.ncbi\.nlm\.nih\.gov|doi\.org)$/.test(hostOf(page.url)) ||
        /\/(?:doi\/(?:abs\/|full\/)?|article\/)10\.\d{4,9}\//i.test(new URL(page.url).pathname)
      ) {
        background.push({ ...page, background: true });
        return;
      }
      skipped.push({ url: page.url, reason: `Published ${date.label}, before this story` });
      return;
    }
    pages.push(page);
  });

  state.skipped_pages = [...(state.skipped_pages ?? []), ...skipped.map(({ url, reason }) => ({ url, reason }))];
  if (known.length) {
    state.evidence = [...known, ...pages, ...background].slice(0, MAX_PAGES + 2);
    return state;
  }
  if (!pages.length) {
    const firstReasons = (list) =>
      list
        .map((page) => page.reason)
        .slice(0, 3)
        .join("; ");
    // A second search can find no other site at all; the first search's reasons still explain the failure.
    const reasons = skipped.length
      ? firstReasons(skipped)
      : `the second search found no other sites; first search: ${firstReasons(state.skipped_pages) || "no pages found"}`;
    const summary = `No readable coverage found (${reasons})`;
    if (skipped.some((page) => page.retryable)) throw new Error(summary);
    if (!state.coverage_retried) {
      // One more search, away from the sites that blocked or paywalled us, before a person has to add URLs.
      state.coverage_retried = true;
      state.searched = false;
      state.unreadable_hosts = [
        ...new Set(skipped.filter((page) => page.unreadable).map((page) => hostOf(page.url))),
      ].filter((host) => host !== SEARCH_REDIRECT_HOST);
      return state;
    }
    throw new PermanentJob(`${summary}. Add supporting URLs and retry.`);
  }
  // Official pages first; the rest keep search order.
  state.evidence = pages
    .sort((a, b) => Number(b.primary) - Number(a.primary))
    .concat(background)
    .slice(0, MAX_PAGES);
  return state;
}
