import "server-only";
import { randomUUID } from "node:crypto";
import { generateForJob } from "@/lib/ai/usage";
import { serverEnv } from "@/lib/env";
import { uploadArticleImage } from "@/lib/storage/article-images";
import { sniffImage } from "@/lib/storage/image-file";
import { MAX_ARTICLE_IMAGE_BYTES } from "@/lib/validation";
import { fetchPublicImage } from "../evidence";
import { networkKindFor } from "./context";
import { DeferredJob, LostLease } from "./errors";
import { imagePrompt } from "./prompts";

/** Errors that must stop the job rather than just skip the image. */
export function stopsJob(error) {
  return (
    error instanceof LostLease ||
    /Automation is paused or off|Draft lease lost/.test(error.message) ||
    (error instanceof DeferredJob && !/budget/i.test(error.message))
  );
}

/** The image to reuse: the feed's own, else the preview image of a page the draft read; null when neither. */
export function imageCandidate(story, source, pages = []) {
  if (story.image_url) return { url: story.image_url, credit: source?.name, pageUrl: story.url, source };
  const page = pages.find((entry) => entry.image_url);
  const pageSource = page && { ...source, name: page.publisher, attribution_note: null };
  return page ? { url: page.image_url, credit: page.publisher, pageUrl: page.url, source: pageSource } : null;
}

export async function sourceImage(db, article, story, candidate) {
  const file = sniffImage(await fetchPublicImage(candidate.url));
  if (!file || file.bytes.length > MAX_ARTICLE_IMAGE_BYTES) throw new Error("not a PNG, JPEG or WebP under 3 MB");
  return {
    storage_path: await uploadArticleImage(db, article, file),
    source_kind: "press",
    credit: candidate.credit,
    source_url: candidate.pageUrl,
    license: candidate.source?.attribution_note ?? "Source image used with credit",
    alt_text: story.title.slice(0, 300),
  };
}

export async function aiImage(db, job, worker, article, draft, assertControls, kind) {
  const model = serverEnv().GEMINI_IMAGE_MODEL;
  const prompt = imagePrompt(draft, kind);
  const generated = await generateForJob(db, job, worker, {
    model,
    operation: "illustrate",
    image: true,
    prompt,
    assertControls,
  });
  const file = sniffImage(generated);
  if (!file) throw new Error("unsupported image format");
  return {
    storage_path: await uploadArticleImage(db, article, file),
    source_kind: "ai_generated",
    ai_model: model,
    ai_prompt: prompt,
    alt_text: `Illustration: ${draft.title}`.slice(0, 300),
  };
}

/**
 * Finds one image for an article, trying each provider in order: the story's own image (feed or source page),
 * then an AI illustration when the website has "Use an AI image when no source image is found" on. A stock-photo provider (Shutterstock)
 * goes between the two. `save` runs on each image found; if it throws, the next provider is tried.
 * A provider's failure only adds a warning (the editor can still upload an image); jobs stop only for stopsJob errors.
 * Returns { image, warnings }.
 */
export async function pickImage(
  { db, job, worker, article, draft, story, website, sources, pages, assertControls },
  save = (image) => image,
) {
  const source = sources.find((row) => row.id === story.source_id);
  const candidate = imageCandidate(story, source, pages);
  const providers = [
    candidate && ["Source image not added", () => sourceImage(db, article, story, candidate)],
    website.generate_illustrations && [
      "AI image not generated",
      () => aiImage(db, job, worker, article, draft, assertControls, networkKindFor(website)),
    ],
  ].filter(Boolean);
  const warnings = [];
  for (const [label, makeImage] of providers) {
    try {
      return { image: await save(await makeImage()), warnings };
    } catch (error) {
      if (stopsJob(error)) throw error;
      warnings.push(`${label}: ${error.message}`);
    }
  }
  return { image: null, warnings };
}

/**
 * Stores the draft's featured image before the article exists, under the article id fixed in state.
 * Image problems only add a warning. Returns warnings.
 */
export async function illustrateStep(db, job, worker, { state, context, assertControls }) {
  state.article_id ??= randomUUID();
  const article = { id: state.article_id, website_id: job.website_id };
  const { image, warnings } = await pickImage({
    ...context,
    db,
    job,
    worker,
    article,
    draft: state.draft,
    pages: state.evidence,
    assertControls,
  });
  state.images = image ? [{ ...image, role: "featured" }] : [];
  return warnings;
}
