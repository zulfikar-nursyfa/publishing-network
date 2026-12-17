import "server-only";
import { randomUUID } from "node:crypto";
import { generateForJob } from "@/lib/ai/usage";
import { serverEnv } from "@/lib/env";
import {
  downloadArticleImage,
  featuredImageUsedElsewhere,
  fileIdentity,
  removeArticleImage,
  uploadUnusedFeaturedImage,
} from "@/lib/storage/article-images";
import { visualHashes, hasVisualMatch } from "@/lib/storage/visual-match";
import { sniffImage } from "@/lib/storage/image-file";
import { MAX_ARTICLE_IMAGE_BYTES } from "@/lib/validation";
import { featuredPreview } from "@/lib/storage/featured-quality";
import { imageCandidates, selectSourceImage, screenPhotos } from "./source-images";
import { networkKindFor } from "./context";
import { DeferredJob, LostLease } from "./errors";
import { rememberRejected, rejectedBefore } from "./rejected-images";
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
  const { candidate, file, hashes } = await selectSourceImage(context, candidates);
  return {
    hashes,
    identity: fileIdentity(file.bytes),
    storage_path: await uploadUnusedFeaturedImage(db, article, file),
    source_kind: "press",
    credit: candidate.credit,
    source_url: candidate.pageUrl,
    license: candidate.source?.attribution_note ?? "Source image used with credit",
    alt_text: draft.title.slice(0, 300),
  };
}

async function aiImage({ db, job, worker, article, draft, assertControls, website }) {
  const model = serverEnv().GEMINI_IMAGE_MODEL;
  const prompt = imagePrompt(
    draft,
    networkKindFor(website),
    Boolean(job.state.illustration_retry),
    website.language,
    Boolean(job.state.rejected_images?.length || job.state.retried_featured_image),
  );
  const generated = await generateForJob(db, job, worker, {
    model,
    operation: "illustrate",
    image: true,
    prompt,
    assertControls,
  });
  const file = sniffImage(generated);
  if (!file || file.bytes.length > MAX_ARTICLE_IMAGE_BYTES)
    throw new Error("Unsupported illustration format or file over 3 MB");
  await featuredPreview(file.bytes);
  const hashes = await visualHashes(file.bytes);
  if (rejectedBefore(job.state, file.bytes, hashes)) throw new Error("This illustration was already rejected.");
  return {
    storage_path: await uploadUnusedFeaturedImage(db, article, file),
    hashes,
    identity: fileIdentity(file.bytes),
    source_kind: "ai_generated",
    ai_model: model,
    ai_prompt: prompt,
    alt_text: `Illustration: ${draft.title}`.slice(0, 300),
  };
}

/** One provider per worker lease. Give generation its own tick after source screening. */
export async function pickImage(
  context,
  save = (image) => image,
  { source = sourceImage, generate = aiImage, screen = screenPhotos, download = downloadArticleImage } = {},
) {
  const { db, job, article, story, sources, pages, assertControls } = context;
  const pending = job.state.pending_illustration;
  const candidates =
    pending || job.state.illustration_retry || job.state.image_fallback ? [] : imageCandidates(story, sources, pages);
  const warnings = job.state.image_fallback ? [job.state.image_fallback] : [];
  // With migration 73 missing, neither provider can attach a file. Fail before paying for either.
  try {
    await featuredImageUsedElsewhere(db, article.website_id, null);
  } catch (error) {
    return { image: null, warnings: [`Source image not added: ${error.message}`] };
  }

  let image;
  let saving = false;
  let fingerprint;
  try {
    if (pending) {
      if (!pending.storage_path.startsWith(`${article.website_id}/${article.id}/`))
        throw new Error("Illustration belongs to a different article");
      image = pending;
      const { bytes } = await download(db, image.storage_path);
      const preview = await featuredPreview(bytes);
      fingerprint = { identity: fileIdentity(bytes), hashes: image.hashes ?? (await visualHashes(bytes)) };
      if (rejectedBefore(job.state, bytes, fingerprint.hashes))
        throw new Error("This illustration was already rejected.");
      if (!(await screen(context, [{ preview }]))) {
        const error = new Error("Illustration did not pass editorial screening. Choose a relevant image.");
        error.rejected = [fingerprint];
        throw error;
      }
      await assertControls();
    } else if (candidates.length) {
      image = await source(context, candidates);
    } else {
      // Keep only the private Storage reference between leases. Never attach an unchecked illustration.
      return { pending: await generate(context) };
    }
    const { hashes = fingerprint?.hashes, identity = fingerprint?.identity, ...fields } = image;
    if (hashes?.length && (await hasVisualMatch(db, article, hashes)))
      throw new Error("This photograph is already featured with different framing.");
    saving = true;
    const saved = await save(image.hashes || image.identity ? fields : image, hashes);
    return { image: saved, visual: hashes ? { path: image.storage_path, hashes, identity } : null, warnings: [] };
  } catch (error) {
    if (stopsJob(error)) throw error;
    // A failed response during attachment may have committed. Never remove a potentially attached file.
    if (image && !saving) await removeArticleImage(db, image.storage_path);
    if (candidates.length) return { fallback: `Source image not added: ${error.message}`, rejected: error.rejected };
    const rejected = error.rejected ?? [];
    const retry =
      !job.state.illustration_retry &&
      /editorial screening|already rejected|already featured|already used|landscape|1200×675|unsupported illustration/i.test(
        error.message,
      );
    return { image: null, retry, rejected, warnings: [...warnings, `AI image not generated: ${error.message}`] };
  }
}

/**
 * Stores the draft's featured image before the article exists, under the article id fixed in state.
 * Image problems only add a warning. Returns warnings.
 */
export async function illustrateStep(db, job, worker, { state, context, assertControls }) {
  state.article_id ??= randomUUID();
  const article = { id: state.article_id, website_id: job.website_id };
  const { image, warnings, fallback, pending, retry, visual, rejected } = await pickImage({
    ...context,
    db,
    job,
    worker,
    article,
    draft: state.draft,
    pages: state.evidence,
    assertControls,
  });
  rememberRejected(state, rejected);
  if (pending) {
    state.pending_illustration = pending;
    return [];
  }
  delete state.pending_illustration;
  if (fallback) {
    state.image_fallback = fallback;
    return [];
  }
  delete state.image_fallback;
  if (retry) {
    state.illustration_retry = true;
    return [];
  }
  delete state.illustration_retry;
  if (visual) state.featured_visual = visual;
  else delete state.featured_visual;
  state.images = image ? [{ ...image, role: "featured" }] : [];
  return warnings;
}
