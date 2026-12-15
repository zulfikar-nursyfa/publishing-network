import "server-only";
import { randomUUID } from "node:crypto";
import { generateForJob } from "@/lib/ai/usage";
import { serverEnv } from "@/lib/env";
import {
  featuredImageUsedElsewhere,
  removeArticleImage,
  uploadUnusedFeaturedImage,
} from "@/lib/storage/article-images";
import { sniffImage } from "@/lib/storage/image-file";
import { imageCandidates, selectSourceImage } from "./source-images";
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

async function sourceImage(context, candidates) {
  const { db, article, draft } = context;
  const { candidate, file } = await selectSourceImage(context, candidates);
  return {
    storage_path: await uploadUnusedFeaturedImage(db, article, file),
    source_kind: "press",
    credit: candidate.credit,
    source_url: candidate.pageUrl,
    license: candidate.source?.attribution_note ?? "Source image used with credit",
    alt_text: draft.title.slice(0, 300),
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
    storage_path: await uploadUnusedFeaturedImage(db, article, file),
    source_kind: "ai_generated",
    ai_model: model,
    ai_prompt: prompt,
    alt_text: `Illustration: ${draft.title}`.slice(0, 300),
  };
}

/** One provider per worker lease. Give generation its own tick after source screening. */
export async function pickImage(context, save = (image) => image, { source = sourceImage, generate = aiImage } = {}) {
  const { db, job, worker, article, draft, story, website, sources, pages, assertControls } = context;
  const candidates = job.state.image_fallback ? [] : imageCandidates(story, sources, pages);
  const warnings = job.state.image_fallback ? [job.state.image_fallback] : [];
  // With migration 73 missing, neither provider can attach a file. Fail before paying for either.
  try {
    await featuredImageUsedElsewhere(db, article.website_id, null);
  } catch (error) {
    return { image: null, warnings: [`Source image not added: ${error.message}`] };
  }

  let image;
  try {
    image = candidates.length
      ? await source(context, candidates)
      : await generate(db, job, worker, article, draft, assertControls, networkKindFor(website));
    return { image: await save(image), warnings };
  } catch (error) {
    if (image) await removeArticleImage(db, image.storage_path);
    if (stopsJob(error)) throw error;
    if (candidates.length) return { fallback: `Source image not added: ${error.message}` };
    return { image: null, warnings: [...warnings, `AI image not generated: ${error.message}`] };
  }
}

/**
 * Stores the draft's featured image before the article exists, under the article id fixed in state.
 * Image problems only add a warning. Returns warnings.
 */
export async function illustrateStep(db, job, worker, { state, context, assertControls }) {
  state.article_id ??= randomUUID();
  const article = { id: state.article_id, website_id: job.website_id };
  const { image, warnings, fallback } = await pickImage({
    ...context,
    db,
    job,
    worker,
    article,
    draft: state.draft,
    pages: state.evidence,
    assertControls,
  });
  if (fallback) {
    state.image_fallback = fallback;
    return [];
  }
  delete state.image_fallback;
  state.images = image ? [{ ...image, role: "featured" }] : [];
  return warnings;
}
