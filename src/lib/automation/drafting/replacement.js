import "server-only";
import { recordAudit } from "@/lib/audit";
import { featuredImageProblem, UNDERSIZED_IMAGE } from "@/lib/storage/featured-check";

// Re-checks may repair an untouched automated duplicate or thumbnail. Never replace an
// editor's choice, its focal point, or a file already sent to WordPress.
export async function duplicateToReplace(db, article, image, state = {}) {
  if (
    !image?.image_identity ||
    image.created_by ||
    image.wp_media_id ||
    image.focal_x != null ||
    article.origin !== "automated" ||
    article.human_edited_at ||
    article.private ||
    article.approved_at ||
    article.published_at ||
    article.wp_post_id ||
    !["in_review", "draft"].includes(article.status)
  )
    return null;
  // Migration 73 updated every legacy image timestamp. Only recover a legacy
  // file when its original job path still matches and no image action was recorded.
  if (image.created_at !== image.updated_at) {
    if (
      !image.storage_path ||
      !state.images?.some((i) => i.role === "featured" && i.storage_path === image.storage_path)
    )
      return null;
    const history = await db
      .from("audit_log")
      .select("id")
      .eq("website_id", article.website_id)
      .eq("entity_type", "article")
      .eq("entity_id", article.id)
      .in("action", ["article.image_edited", "article.image_uploaded", "article.image_chosen", "article.image_removed"])
      .limit(1);
    if (history.error || history.data.length) return null;
  }
  const problem = await featuredImageProblem(db, article, image);
  if (!problem) return null;
  if (problem.startsWith(UNDERSIZED_IMAGE)) return { id: image.id, updated_at: image.updated_at, undersized: true };
  return { id: image.id, updated_at: image.updated_at };
}

export async function attachReplacement(db, job, article, image, previous) {
  // An explicit focal pair runs migration 75's parent row lock and status check,
  // including on insert. The old object is retained for recovery.
  const fields = { focal_x: 50, focal_y: 50, ...image };
  const query = previous
    ? db
        .from("article_images")
        .update({
          url: null,
          credit: null,
          license: null,
          license_url: null,
          caption: null,
          source_url: null,
          ai_model: null,
          ai_prompt: null,
          ...fields,
        })
        .eq("website_id", article.website_id)
        .eq("article_id", article.id)
        .eq("id", previous.id)
        .eq("role", "featured")
        .eq("updated_at", previous.updated_at)
        .is("wp_media_id", null)
        .is("created_by", null)
    : db
        .from("article_images")
        .insert({ ...fields, article_id: article.id, website_id: article.website_id, role: "featured" });
  const { error, data } = await query.select("id").maybeSingle();
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  if (!data) throw new Error("The featured image changed during the re-check.");
  await recordAudit({
    action: "automation.review_image_repaired",
    entityType: "article",
    entityId: article.id,
    websiteId: article.website_id,
    details: {
      job_id: job.id,
      image_id: data.id,
      image_provider: image.provider_asset?.split(":")[0],
      internal_test: image.internal_test,
      replaced_duplicate: Boolean(previous && !previous.undersized),
      replaced_thumbnail: Boolean(previous?.undersized),
    },
  });
  return image;
}
