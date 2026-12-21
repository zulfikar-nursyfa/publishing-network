"use server";

import { revalidatePath } from "next/cache";
import { randomUUID } from "node:crypto";
import { recordAudit } from "@/lib/audit";
import { generateForEditor } from "@/lib/ai/editor";
import { GeminiError } from "@/lib/ai/gemini";
import { photoScreenRequest, screeningProblem } from "@/lib/automation/drafting/photo-screen";
import { featuredImageProblem } from "@/lib/storage/featured-check";
import { requireUser, requireWebsite } from "@/lib/auth";
import { removeArticleImage, uploadArticleImage } from "@/lib/storage/article-images";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  currentImageCheck,
  readFeaturedFile,
  stageFeaturedCheck,
  stageFeaturedOption,
} from "@/lib/storage/featured-index";
import { visualHashes } from "@/lib/storage/visual-match";
import { featuredDimensions, featuredPreview } from "@/lib/storage/featured-quality";
import { ImageFileError, readImageFile } from "@/lib/storage/image-file";
import { createClient } from "@/lib/supabase/server";
import { MAX_ARTICLE_IMAGE_BYTES, articleImageSchema, featuredImageSchema, fieldErrorsFrom } from "@/lib/validation";

/** Same rule as article content: images are frozen once approved. */
const EDITABLE = ["draft", "in_review", "rejected"];

async function loadEditableArticle(articleId) {
  const user = await requireUser();
  const supabase = await createClient();
  // RLS returns nothing for articles on websites the user is not assigned to.
  const { data: article } = await supabase
    .from("articles")
    .select("id, website_id, status, title, excerpt, version")
    .eq("id", articleId)
    .maybeSingle();
  if (!article) return { error: "Article not found" };
  if (!EDITABLE.includes(article.status))
    return { error: "Approved or published articles cannot be changed. Return it to draft first." };
  const { data: current, error } = await supabase
    .from("article_images")
    .select("id, storage_path, updated_at, alt_text, caption, credit, source_kind, image_identity, focal_x, focal_y")
    .eq("article_id", articleId)
    .eq("website_id", article.website_id)
    .eq("role", "featured")
    .maybeSingle();
  if (error) return { error: "Could not load the current image. Reload and try again." };
  return { user, supabase, article, current };
}

/** Explicit editorial advice for an existing file. Never enqueue a replacement or edit the draft. */
export async function checkSavedImage(articleId, imageId, updatedAt) {
  const { error, article, current, supabase } = await loadEditableArticle(articleId);
  if (error) return { error };
  const stale = "The article or image changed. Reload before checking again.";
  if (!current?.storage_path || current.id !== imageId || current.updated_at !== updatedAt) return { error: stale };
  const { website, user } = await requireWebsite(article.website_id);
  if (website.archived_at) return { error: "This website is archived." };
  const admin = createAdminClient();
  try {
    const problem = await featuredImageProblem(admin, article, current);
    if (problem) return { error: problem };
    const { bytes } = await readFeaturedFile(supabase, { ...current, website_id: website.id, article_id: article.id });
    const preview = await featuredPreview(bytes, { automatic: false });
    const { data: network, error: settingsError } = await admin
      .from("network_settings")
      .select("default_ai_model")
      .single();
    if (settingsError) return { error: "Could not load image screening settings." };
    const request = await photoScreenRequest(
      { website, network, draft: article, includeCard: true, checkPosition: true },
      [{ ...current, preview }],
    );
    const result = await generateForEditor(admin, website.id, {
      ...request,
      maxOutputTokens: 2048,
      imageRequest: randomUUID(),
    });
    const advice = screeningProblem(result, current.source_kind, { ...current, ...(await featuredDimensions(bytes)) });
    await recordAudit({
      action: "article.image_checked",
      entityType: "article",
      entityId: article.id,
      websiteId: website.id,
      actorId: user.id,
      details: {
        image_id: imageId,
        passed: !advice,
        issue:
          advice && result.issue === "none"
            ? result.requires_photo && current.source_kind === "ai_generated"
              ? "authenticity"
              : "framing"
            : result.issue,
      },
    });
    const latest = await loadEditableArticle(articleId);
    if (
      latest.article?.version !== article.version ||
      latest.current?.id !== imageId ||
      latest.current.updated_at !== updatedAt
    )
      return { error: stale };
    return advice
      ? { error: advice }
      : {
          ok: true,
          message: "No obvious visual issues found. Verify the subject, date and usage rights before approval.",
        };
  } catch (err) {
    if (err instanceof GeminiError || err instanceof ImageFileError) return { error: err.message };
    return { error: "Could not check the saved image. Try again." };
  }
}

export async function saveFeaturedImage(articleId, _prev, formData) {
  const { error: loadError, user, supabase, article, current } = await loadEditableArticle(articleId);
  if (loadError) return { error: loadError };
  const stale = "The featured image changed. Reload the article before saving again.";
  if (formData.get("image_id") !== (current?.id ?? "") || formData.get("image_version") !== (current?.updated_at ?? ""))
    return { error: stale };
  const parsed = featuredImageSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Check the highlighted fields", fieldErrors: fieldErrorsFrom(parsed.error) };

  let path = null;
  try {
    const file = await readImageFile(formData.get("file"), MAX_ARTICLE_IMAGE_BYTES, "Image");
    if (!file && !current) return { error: "Choose an image", fieldErrors: { file: "Required" } };
    if (file) {
      await featuredPreview(file.bytes, { automatic: false });
      const hashes = await visualHashes(file.bytes);
      path = await uploadArticleImage(supabase, article, file);
      await stageFeaturedCheck(createAdminClient(), article, path, hashes);
    }
  } catch (error) {
    if (path) await removeArticleImage(supabase, path);
    return { error: error.message, fieldErrors: { file: error.message } };
  }

  // Focus belongs to the post. A position-only edit can reuse the same WordPress upload.
  const mediaChanged =
    path || ["alt_text", "caption", "credit", "source_kind"].some((key) => current?.[key] !== parsed.data[key]);
  const columns = {
    ...parsed.data,
    ...(path ? { storage_path: path, url: null, ai_prompt: null, ai_model: null } : {}),
    ...(mediaChanged ? { wp_media_id: null } : {}),
  };
  const query = current
    ? supabase
        .from("article_images")
        .update(columns)
        .eq("id", current.id)
        .eq("article_id", articleId)
        .eq("website_id", article.website_id)
        .eq("role", "featured")
        .eq("updated_at", current.updated_at)
    : supabase.from("article_images").insert({
        ...columns,
        article_id: articleId,
        website_id: article.website_id,
        role: "featured",
        created_by: user.id,
      });
  const { data: saved, error } = await query.select("id").maybeSingle();
  if (error || !saved) {
    await removeArticleImage(supabase, path);
    return { error: error?.message ?? stale };
  }
  if (path && current) await removeArticleImage(supabase, current.storage_path);

  await recordAudit({
    action: path ? "article.image_uploaded" : "article.image_edited",
    entityType: "article",
    entityId: articleId,
    websiteId: article.website_id,
    actorId: user.id,
    details: {
      image_id: saved.id,
      source_kind: parsed.data.source_kind,
      credit: parsed.data.credit,
      focal_x: parsed.data.focal_x,
      focal_y: parsed.data.focal_y,
    },
  });
  revalidatePath(`/articles/${articleId}`);
  return { ok: true, message: "Featured image saved." };
}

/** Makes another stored image (e.g. the AI illustration instead of the source photo) the featured one. */
export async function chooseFeaturedImage(articleId, imageId) {
  const { error: loadError, user, supabase, article } = await loadEditableArticle(articleId);
  if (loadError) return { error: loadError };
  const { data: option } = await supabase
    .from("article_images")
    .select("storage_path")
    .eq("website_id", article.website_id)
    .eq("article_id", articleId)
    .eq("id", imageId)
    .eq("role", "option")
    .maybeSingle();
  if (!option) return { error: "That image is unavailable. Reload and try again." };
  if (option.storage_path) {
    try {
      await stageFeaturedOption(createAdminClient(), article, option);
    } catch {
      return { error: "Choose a readable image at least 1200×675 pixels, or try again." };
    }
  }
  const { error } = await supabase.rpc("choose_article_featured_image", {
    target_article: articleId,
    option_image: imageId,
  });
  if (error) return { error: error.message };
  await recordAudit({
    action: "article.image_chosen",
    entityType: "article",
    entityId: articleId,
    websiteId: article.website_id,
    actorId: user.id,
    details: { image_id: imageId },
  });
  revalidatePath(`/articles/${articleId}`);
  return { ok: true, message: "Featured image changed." };
}

export async function rejectFeaturedImage(articleId, imageId, updatedAt) {
  const { error: loadError, user, supabase, article, current } = await loadEditableArticle(articleId);
  if (loadError) return { error: loadError };
  if (!current || current.id !== imageId || current.updated_at !== updatedAt)
    return { error: "The featured image changed. Reload and try again." };
  const admin = createAdminClient();
  let hashes = [];
  if (current.storage_path) {
    try {
      hashes = (await currentImageCheck(admin, article, current)).hashes;
    } catch {
      return { error: "Could not check this image for reuse. Try again." };
    }
  }
  const { data: jobId, error } = await admin.rpc("reject_article_featured_image", {
    target_website: article.website_id,
    target_article: articleId,
    target_image: current.id,
    expected_update: current.updated_at,
    visual_hashes: hashes,
  });
  if (error) return { error: error.message };
  await removeArticleImage(supabase, current.storage_path);
  await recordAudit({
    action: "article.image_rejected",
    entityType: "article",
    entityId: articleId,
    websiteId: article.website_id,
    actorId: user.id,
    details: { image_id: current.id, job_id: jobId },
  });
  revalidatePath(`/articles/${articleId}`);
  return { ok: true, message: "Image rejected. A different image will be selected if one passes review." };
}

export async function removeFeaturedImage(articleId) {
  const { error: loadError, user, supabase, article, current } = await loadEditableArticle(articleId);
  if (loadError) return { error: loadError };
  if (!current) return { error: "There is no featured image to remove." };
  const { error } = await supabase.from("article_images").delete().eq("id", current.id);
  if (error) return { error: error.message };
  await removeArticleImage(supabase, current.storage_path);
  await recordAudit({
    action: "article.image_removed",
    entityType: "article",
    entityId: articleId,
    websiteId: article.website_id,
    actorId: user.id,
  });
  revalidatePath(`/articles/${articleId}`);
  return { ok: true, message: "Featured image removed." };
}

/**
 * Stores an image for the article body and returns the [image:<id>] line that places it. The body
 * keeps it only once the article is saved; publishing uploads it to WordPress with its credit.
 */
export async function addInlineImage(articleId, _prev, formData) {
  const { error: loadError, user, supabase, article } = await loadEditableArticle(articleId);
  if (loadError) return { error: loadError };
  const parsed = articleImageSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Check the highlighted fields", fieldErrors: fieldErrorsFrom(parsed.error) };

  let path;
  try {
    const file = await readImageFile(formData.get("file"), MAX_ARTICLE_IMAGE_BYTES, "Image");
    if (!file) return { error: "Choose an image", fieldErrors: { file: "Required" } };
    path = await uploadArticleImage(supabase, article, file);
  } catch (error) {
    return { error: error.message, fieldErrors: { file: error.message } };
  }

  const { data: image, error } = await supabase
    .from("article_images")
    .insert({
      ...parsed.data,
      storage_path: path,
      article_id: articleId,
      website_id: article.website_id,
      role: "inline",
      created_by: user.id,
    })
    .select("id")
    .single();
  if (error) {
    await removeArticleImage(supabase, path);
    return { error: error.message };
  }
  await recordAudit({
    action: "article.inline_image_added",
    entityType: "article",
    entityId: articleId,
    websiteId: article.website_id,
    actorId: user.id,
    details: { image_id: image.id, source_kind: parsed.data.source_kind, credit: parsed.data.credit },
  });
  return { ok: true, message: "Image added to the body. Save the article to keep it.", marker: `[image:${image.id}]` };
}
