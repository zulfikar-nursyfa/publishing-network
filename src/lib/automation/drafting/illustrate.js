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

/** Whether to make an AI image, by AI_ILLUSTRATIONS mode (off, fallback, always); "always" still follows the website's setting. */
export function aiWanted(mode, website, hasImage) {
  if (mode === "always") return !hasImage || Boolean(website.generate_illustrations);
  return mode === "fallback" && !hasImage;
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
 * Stores the draft's images before the article exists, under the article id fixed in state:
 * the source's image (from the feed or the page it came from) and an AI illustration (when none was found, or always if switched on).
 * The first becomes the featured image, the other an option for the editor.
 * Image problems only add a warning; the editor can still upload an image. Returns warnings.
 */
export async function illustrateStep(db, job, worker, { state, context, assertControls }) {
  state.article_id ??= randomUUID();
  const article = { id: state.article_id, website_id: job.website_id };
  const { story, website, sources } = context;
  const source = sources.find((row) => row.id === story.source_id);
  const images = [];
  const warnings = [];

  const candidate = imageCandidate(story, source, state.evidence);
  if (candidate) {
    try {
      images.push(await sourceImage(db, article, story, candidate));
    } catch (error) {
      warnings.push(`Source image not added: ${error.message}`);
    }
  }

  if (aiWanted(serverEnv().AI_ILLUSTRATIONS, website, images.length > 0)) {
    try {
      images.push(await aiImage(db, job, worker, article, state.draft, assertControls, networkKindFor(website)));
    } catch (error) {
      if (stopsJob(error)) throw error;
      warnings.push(`AI image not generated: ${error.message}`);
    }
  }

  state.images = images.map((image, index) => ({ ...image, role: index === 0 ? "featured" : "option" }));
  return warnings;
}
