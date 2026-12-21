import "server-only";
import { imageMode } from "@/lib/images/providers";
import { discoveryStep } from "@/lib/images/pipeline";
import { randomUUID } from "node:crypto";
import { generateForJob } from "@/lib/ai/usage";
import { ImageLimit } from "@/lib/ai/image-budget";
import { serverEnv } from "@/lib/env";
import {
  downloadArticleImage,
  FEATURED_IMAGE_REUSED,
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
import { isDeferred, LostLease } from "./errors";
import { rememberRejected, rejectedBefore } from "./rejected-images";
import { imagePrompt } from "./prompts";

/** Errors that must stop the job rather than just skip the image. */
export function stopsJob(error) {
  return error instanceof LostLease || /Draft lease lost/i.test(error.message) || isDeferred(error);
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
    job.state.rejected_images?.length || (job.state.retried_featured_image ? 1 : 0),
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
  const mode = imageMode();
  if (mode === "legacy" && job.state.image_search) {
    // A rollback cannot turn a previously screened test choice into an ordinary source image.
    return {
      image: null,
      rejected: job.state.image_search.rejected,
      warnings: ["Source image not added: image mode changed. Choose an image or retry selection."],
    };
  }
  const pending = job.state.pending_illustration;
  if (mode !== "legacy" && !pending && !job.state.illustration_retry && !job.state.image_fallback)
    return discoveryStep(context, job.state.image_search, save);
  const requiresPhoto = job.state.verification?.requires_photo;
  const photoWarning =
    "Source image not added: choose an authentic, credited photograph of the subject. AI illustrations are unsuitable.";
  const candidates =
    pending || job.state.illustration_retry || job.state.image_fallback ? [] : imageCandidates(story, sources, pages);
  const warnings = job.state.image_fallback ? [job.state.image_fallback] : [];
  if (requiresPhoto && !candidates.length) return { image: null, warnings: [...warnings, photoWarning] };
  // With migration 73 missing, neither provider can attach a file. Fail before paying for either.
  try {
    await featuredImageUsedElsewhere(db, article.website_id, null);
  } catch (error) {
    if (stopsJob(error)) throw error;
    return { image: null, warnings: [`Source image not added: ${error.message}`] };
  }

  let image;
  let saving = false;
  let fingerprint;
  let pendingPreview;
  try {
    if (pending) {
      if (!pending.storage_path.startsWith(`${article.website_id}/${article.id}/`))
        throw new Error("Illustration belongs to a different article");
      image = pending;
      const { bytes } = await download(db, image.storage_path);
      pendingPreview = await featuredPreview(bytes);
      fingerprint = { identity: fileIdentity(bytes), hashes: pending.hashes ?? (await visualHashes(bytes)) };
      if (rejectedBefore(job.state, bytes, fingerprint.hashes))
        throw new Error("This illustration was already rejected.");
    } else if (candidates.length) {
      image = await source(context, candidates);
      fingerprint = { identity: image.identity, hashes: image.hashes };
    } else {
      // Keep only the private Storage reference between leases. Never attach an unchecked illustration.
      return { pending: await generate(context) };
    }
    const { hashes = fingerprint.hashes, identity = fingerprint.identity, ...fields } = image;
    // Another article can win the photo during source screening or between illustration leases.
    if (hashes?.length && (await hasVisualMatch(db, article, hashes)))
      throw Object.assign(new Error("This photograph is already featured with different framing."), {
        code: FEATURED_IMAGE_REUSED,
      });
    if (pending) {
      const screened = await screen({ ...context, includeCard: mode !== "legacy" }, [
        { preview: pendingPreview, source_kind: "ai_generated" },
      ]);
      if (!screened) {
        const error = new Error("Illustration did not pass editorial screening. Choose a relevant image.");
        error.rejected = [fingerprint];
        throw error;
      }
      if (screened.alt_text) fields.alt_text = screened.alt_text;
      await assertControls();
    }
    saving = true;
    const saved = await save(image.hashes || image.identity ? fields : image, hashes);
    return { image: saved, visual: hashes ? { path: image.storage_path, hashes, identity } : null, warnings: [] };
  } catch (error) {
    // Keep the pending file and step intact while the worker waits for budget.
    if (stopsJob(error)) throw error;
    // PN001 rolls back the attachment. Other failed responses might have committed.
    const conflict = error.code === FEATURED_IMAGE_REUSED;
    const rejected =
      (conflict || error.requiresPhoto) && fingerprint?.identity ? [fingerprint] : (error.rejected ?? []);
    if (image && (!saving || conflict)) await removeArticleImage(db, image.storage_path);
    if (error instanceof ImageLimit)
      return {
        image: null,
        warnings: [...warnings, "Source image not added: " + error.message + " Choose or upload an image."],
      };
    if (requiresPhoto || error.requiresPhoto)
      return {
        image: null,
        rejected,
        warnings: error.requiresPhoto ? [photoWarning] : [`Source image not added: ${error.message}`, photoWarning],
      };
    if (candidates.length) return { fallback: `Source image not added: ${error.message}`, rejected };
    const retry =
      !job.state.illustration_retry &&
      (conflict ||
        /editorial screening|already rejected|already featured|already used|landscape|1200×675|unsupported illustration/i.test(
          error.message,
        ));
    return { image: null, retry, rejected, warnings: [...warnings, `AI image not generated: ${error.message}`] };
  }
}

/**
 * Stores the draft's featured image before the article exists, under the article id fixed in state.
 * Budget limits defer this step. Exhausted image choices leave warnings on an editable draft.
 */
export async function illustrateStep(db, job, worker, { state, context, assertControls }) {
  state.article_id ??= randomUUID();
  const article = { id: state.article_id, website_id: job.website_id };
  const { image, warnings, fallback, pending, retry, visual, rejected, progress } = await pickImage({
    ...context,
    db,
    job,
    worker,
    article,
    draft: state.draft,
    pages: state.evidence,
    assertControls,
  });
  if (progress) {
    state.image_search = progress;
    return [];
  }
  delete state.image_search;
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
