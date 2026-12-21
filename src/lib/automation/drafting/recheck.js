import "server-only";
import { imageMode } from "@/lib/images/providers";
import { generateForJob } from "@/lib/ai/usage";
import {
  checkVerification,
  quotedPages,
  COPIED_WARNING,
  copiedPassages,
  copiedWarning,
  draftSentences,
  verificationSchema,
} from "../draft-checks";
import { collectEvidence, pageKey, isListing } from "../evidence";
import { sameReport } from "./collect";
import { outletCount } from "../publishers";
import { loginPage } from "../page-text";
import { TEXT_WARNINGS, textWarnings } from "../text-checks";
import { checkedArticle } from "../warning-feedback";
import { UNREAD_SOURCE } from "../unread-source";
import { networkKindFor, networkRulesFor, nicheGuideFor } from "./context";
import { PermanentJob } from "./errors";
import { duplicateToReplace, attachReplacement } from "./replacement";
import { rememberRejected } from "./rejected-images";
import { stageFeaturedCheck } from "@/lib/storage/featured-index";
import { pickImage } from "./illustrate";
import { bodyText } from "@/lib/publishing/content";
import { verifyPrompt } from "./prompts";
import { promptData } from "./write";

/**
 * Re-check after edits, run on a finished draft job: recollect → reverify → (reillustrate: the source's image, else an AI one).
 * Each step returns the new state and the next step, or null when the job is finished again.
 */

const MAX_PAGES = 7;
const EDITABLE = ["draft", "in_review", "rejected"];
const REPLACED = [
  "AI verification did not pass",
  "Verification: ",
  "Unsupported claim: ",
  "Not checked by AI verification: ",
  "Re-check ",
  "Registry unavailable.",
  "Shorten the headline",
  COPIED_WARNING,
  ...TEXT_WARNINGS,
];
const IMAGE_WARNING = /^(AI image not generated|Source image not added): /;
const NO_CATEGORY = "The draft has no category";
// checkResearch's corroboration warnings; two outlets meet the rule even for a sensitive story.
const SINGLE_SOURCE = [
  "Sensitive or consequential story without a second independent source",
  "No official source and only one outlet supports the story",
];

export { outletCount } from "../publishers";

/** Warnings after a re-check: the old verification results give way to the new ones; fixed problems go. */
export function recheckedWarnings(previous, fresh, { hasCategory, hasImage, outlets = 0 }) {
  const kept = (previous ?? []).filter(
    (warning) =>
      !REPLACED.some((prefix) => warning.startsWith(prefix)) &&
      !(hasCategory && warning.startsWith(NO_CATEGORY)) &&
      !(hasImage && IMAGE_WARNING.test(warning)) &&
      !(outlets >= 2 && SINGLE_SOURCE.includes(warning)),
  );
  return [...new Set([...kept, ...fresh])];
}

/** The review note complete_draft_job writes, with the current warnings. */
export function draftReviewNote(warnings) {
  const note = "AI draft. Human review is required; verify facts, dates, names and sources before approval.";
  return (warnings.length ? `${note}\n\nCheck these warnings:\n- ${warnings.join("\n- ")}` : note).slice(0, 4000);
}

async function loadArticle(db, job) {
  const [article, featured] = await Promise.all([
    db
      .from("articles")
      .select(
        "id, website_id, title, excerpt, body, seo_title, meta_description, category_id, sensitive,status,origin,human_edited_at,private,wp_post_id,approved_at,published_at,version",
      )
      .eq("id", job.article_id)
      .eq("website_id", job.website_id)
      .single(),
    db
      .from("article_images")
      .select("id,updated_at,created_at,created_by,wp_media_id,focal_x,image_identity,storage_path")
      .eq("article_id", job.article_id)
      .eq("website_id", job.website_id)
      .eq("role", "featured")
      .maybeSingle(),
  ]);
  if (article.error || featured.error) throw new Error("Could not load the article to re-check");
  if (!EDITABLE.includes(article.data.status)) throw new PermanentJob("This article is no longer editable.");
  // Editor bodies are HTML; the verifier and text checks compare words, not markup.
  return {
    ...article.data,
    body: bodyText(article.data.body),
    hasImage: Boolean(featured.data),
    featured: featured.data,
  };
}

class UnreadableSources extends PermanentJob {
  constructor(warnings) {
    super("Re-check found no readable source pages. Paste source text or add accessible article pages.");
    this.warnings = warnings;
  }
}

/** Keep prior verification findings until a successful check replaces them, even when every URL failed. */
export function failedRecheckWarnings(previous = [], error, message) {
  const kept = previous.filter(
    (warning) => !warning.startsWith(error instanceof UnreadableSources ? "Re-check " : "Re-check stopped:"),
  );
  return [
    ...new Set([
      ...kept,
      ...(error instanceof UnreadableSources ? error.warnings : []),
      `Re-check stopped: ${message}`,
    ]),
  ];
}

/** Refresh sources after edits. Pasted evidence is authoritative, cached copies are a fallback. */
async function recollectStep(db, job, worker, { context, read = collectEvidence }) {
  const state = structuredClone(job.state);
  delete state.image_search;
  delete state.image_fallback;
  delete state.replace_featured;
  delete state.illustration_retry;
  delete state.pending_illustration;
  const { data: sources, error } = await db
    .from("article_sources")
    .select("url")
    .eq("article_id", job.article_id)
    .eq("website_id", job.website_id);
  if (error) throw new Error("Could not load the article's sources");
  // Pages read before (by the draft or an earlier re-check) are reused, so a site that now refuses
  // (HTTP 403/429) or a link written in another encoding does not lose its text (PM review 30 Nov).
  const collected = new Map(
    [...(state.evidence ?? []), ...(state.checked_evidence ?? [])]
      .filter((page) => page.pasted || (page.text && !loginPage(page.title ?? "", page.text)))
      .map((page) => [pageKey(page.url), page]),
  );
  const unique = [...new Map(sources.map((source) => [pageKey(source.url), source.url])).values()];
  const urls = unique.slice(0, MAX_PAGES);
  const robots = new Map();
  const results = await Promise.all(
    urls.map(async (url) => {
      const cached = collected.get(pageKey(url));
      if (isListing(url)) return { warning: `Re-check needs a direct article link instead of a listing: ${url}` };
      if (cached?.pasted) return { page: cached };
      try {
        const page = await read(url, context.sources, { images: imageMode() === "web_test", robots });
        if (isListing(page.url))
          return { warning: `Re-check needs a direct article link instead of a listing: ${url}` };
        return { page };
      } catch (error) {
        const hint = cached
          ? "Used a saved copy. Paste the current text if the page has changed."
          : "Paste the article text below or add another accessible source.";
        return { page: cached, warning: `${UNREAD_SOURCE}${url}: ${error.message}. ${hint}` };
      }
    }),
  );
  state.recheck_evidence = [];
  for (const { page } of results) {
    if (
      page &&
      !state.recheck_evidence.some((p) => pageKey(p.url) === pageKey(page.url) || sameReport(p.text, page.text))
    )
      state.recheck_evidence.push(page);
  }
  state.recheck_skipped = [
    ...results.map(({ warning }) => warning).filter(Boolean),
    ...unique.slice(MAX_PAGES).map((url) => `Re-check did not read ${url}: it reads ${MAX_PAGES} sources at most`),
  ];
  if (!state.recheck_evidence.length) throw new UnreadableSources(state.recheck_skipped);
  return { state, next: "reverify" };
}

/** An independent AI fact check of the article as saved now, against its current sources. */
async function reverifyStep(db, job, worker, { context, model, assertControls }) {
  const state = structuredClone(job.state);
  const article = await loadArticle(db, job);
  const sentences = draftSentences(article);
  state.verification = await generateForJob(db, job, worker, {
    model,
    operation: "verify",
    schema: verificationSchema,
    assertControls,
    prompt: verifyPrompt(
      promptData(context, state.recheck_evidence, { verifying: true }),
      sentences,
      nicheGuideFor(context.website),
      networkRulesFor(context.website),
    ),
  });
  const supporting = new Set(quotedPages(state.verification, state.recheck_evidence));
  const outlets = outletCount(state.recheck_evidence.filter((p) => supporting.has(p.url)));
  const copied = copiedPassages(article, state.recheck_evidence);
  const checkedAt = new Date();
  state.warnings = recheckedWarnings(
    state.warnings,
    [
      ...(state.recheck_skipped ?? []),
      ...state.recheck_evidence
        .filter((p) => p.registry_url)
        .map((p) => `Registry unavailable. Check the public summary against ${p.registry_url} before approval.`),
      ...((networkKindFor(context.website) === "health" ||
        state.verification.sensitive ||
        state.research?.corroboration?.required) &&
      outlets < 2
        ? [SINGLE_SOURCE[0]]
        : []),
      ...(copied.length ? [copiedWarning(copied)] : []),
      ...checkVerification(state.verification, [], state.recheck_evidence, sentences),
      ...textWarnings(article, state.recheck_evidence, {
        language: context.website.language,
        kind: networkKindFor(context.website),
        today: checkedAt,
      }),
    ],
    {
      hasCategory: Boolean(article.category_id),
      hasImage: article.hasImage,
      outlets,
    },
  );
  // Kept so a reviewer's verdict on a warning saves the text and pages it came from, even after later edits.
  state.checked_evidence = state.recheck_evidence;
  state.checked_article = checkedArticle(article);
  // Verdicts given before this on warnings worded the same every check were about the old result.
  state.checked_at = checkedAt.toISOString();
  delete state.recheck_evidence;
  delete state.recheck_skipped;
  const replacement = await duplicateToReplace(db, article, article.featured, state);
  if (replacement) state.replace_featured = { ...replacement, version: article.version };
  const imageNeeded = !article.hasImage || Boolean(replacement);
  if (imageNeeded) state.image_version = article.version;
  return { state, next: imageNeeded ? "reillustrate" : null };
}

/** A source or AI image (see pickImage) for a missing, undersized or reused file; failures only leave warnings. */
async function reillustrateStep(db, job, worker, { context, assertControls }) {
  const state = structuredClone(job.state);
  const article = await loadArticle(db, job);
  const prior = state.replace_featured;
  const current = prior && (await duplicateToReplace(db, article, article.featured, state));
  if (
    (state.image_version != null && state.image_version !== article.version) ||
    article.private ||
    article.wp_post_id ||
    article.published_at ||
    article.approved_at ||
    (prior
      ? current?.id !== prior.id || current.updated_at !== prior.updated_at || prior.version !== article.version
      : article.hasImage)
  ) {
    delete state.image_search;
    delete state.image_version;
    delete state.replace_featured;
    delete state.illustration_retry;
    delete state.image_fallback;
    delete state.pending_illustration;
    return { state, next: null };
  }
  const { warnings, fallback, pending, retry, visual, rejected, progress } = await pickImage(
    {
      ...context,
      db,
      job,
      worker,
      article,
      draft: article,
      pages: state.checked_evidence ?? state.evidence,
      assertControls,
    },
    async (image, hashes) => {
      const latest = await loadArticle(db, job);
      if (
        latest.version !== article.version ||
        latest.status !== article.status ||
        latest.private ||
        latest.wp_post_id ||
        latest.approved_at ||
        latest.published_at ||
        (!prior && latest.hasImage)
      )
        throw new Error("Article changed during illustration");
      if (prior) {
        const match = await duplicateToReplace(db, latest, latest.featured, state);
        if (match?.id !== prior.id || match.updated_at !== prior.updated_at)
          throw new Error("Image changed during illustration");
      }
      await stageFeaturedCheck(db, latest, image.storage_path, hashes);
      await assertControls();
      return attachReplacement(db, job, latest, image, prior);
    },
  );
  if (progress)
    return { state: { ...state, image_search: progress, image_version: article.version }, next: "reillustrate" };
  delete state.image_search;
  rememberRejected(state, rejected);
  if (pending) return { state: { ...state, pending_illustration: pending }, next: "reillustrate" };
  delete state.image_fallback;
  delete state.pending_illustration;
  if (fallback) return { state: { ...state, image_fallback: fallback }, next: "reillustrate" };
  if (retry) return { state: { ...state, illustration_retry: true }, next: "reillustrate" };
  delete state.illustration_retry;
  delete state.image_version;
  delete state.replace_featured;
  if (visual) state.featured_visual = visual;
  if (prior && warnings.length) warnings.unshift("Source image not added: replace the featured image before approval.");
  const others = (state.warnings ?? []).filter((existing) => !IMAGE_WARNING.test(existing));
  state.warnings = [...others, ...warnings];
  return { state, next: null };
}

export const RECHECK_STEPS = { recollect: recollectStep, reverify: reverifyStep, reillustrate: reillustrateStep };

/** Rewrites the automatic review note with the re-checked warnings; a note an editor replaced is kept. */
export async function syncReviewNote(db, job, warnings) {
  const { error } = await db
    .from("articles")
    .update({ review_note: draftReviewNote(warnings) })
    .eq("id", job.article_id)
    .eq("website_id", job.website_id)
    .in("status", EDITABLE)
    .like("review_note", "AI draft. Human review is required%");
  if (error) throw new Error(`Could not update the review note: ${error.message}`);
}
