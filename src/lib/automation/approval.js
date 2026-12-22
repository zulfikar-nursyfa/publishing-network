import "server-only";
import { featuredImageProblem } from "@/lib/storage/featured-check";
import { bodyText } from "@/lib/publishing/content";
import { localDate } from "@/lib/schedule";
import { dosingInstructions, freshnessWarnings, safetyWarnings } from "./text-checks";

export function staleArticleProblem(article, timezone) {
  if (article.origin !== "automated") return null;
  const today = new Date(localDate(new Date(), timezone ?? "UTC"));
  return freshnessWarnings({ ...article, body: bodyText(article.body) }, today)[0] ?? null;
}

export function savedSafetyWarnings(article) {
  const saved = { ...article, body: bodyText(article.body) };
  const warnings = safetyWarnings(saved);
  if (dosingInstructions(saved).length) warnings.push("Medicine or dose instructions");
  return warnings;
}

async function reviewConcern(db, article) {
  const [safety] = savedSafetyWarnings(article);
  if (safety) return safety;
  // Review notes can be replaced on submission. Read the last check from the article's job.
  const { data, error } = await db
    .from("jobs")
    .select("warnings:state->warnings")
    .eq("website_id", article.website_id)
    .eq("article_id", article.id)
    .maybeSingle();
  if (error) return "Could not load editorial warnings";
  return data?.warnings?.find(
    (w) =>
      /^(Unsupported claim:|Not checked by AI verification|AI verification did not pass|Verification:|Health claims of certainty|Medical review claimed|Sensitive or consequential story|Film release year)/.test(
        w,
      ) ||
      (article.sensitive && w.startsWith("No official source and only one outlet")),
  );
}

// The caller must already have access to the article. Use a server client so
// reuse checks include sites outside the reviewer's assignments. Never return
// the identity, URL or title of the other article.
export async function approvalProblem(db, article, { automatic = false } = {}) {
  if (article.origin === "automated") {
    if (!article.category_id) return "Choose a category before approving this draft.";
    const category = await db
      .from("categories")
      .select("id,websites(timezone)")
      .eq("website_id", article.website_id)
      .eq("id", article.category_id)
      .is("archived_at", null)
      .maybeSingle();
    if (category.error || !category.data) return "Check that this draft has an active category on this website.";
    const stale = staleArticleProblem(article, category.data.websites?.timezone);
    if (stale) return stale;
    if (automatic) {
      const concern = await reviewConcern(db, article);
      if (concern) return concern;
    }
  }
  return articleImageProblem(db, article);
}

// A review submission always needs a photo, including manually written articles.
// Keep the existing direct approval rules for manual articles and syndicated copies.
export async function articleImageProblem(db, article, { submitting = false } = {}) {
  const { data: image, error } = await db
    .from("article_images")
    .select("id,storage_path,image_identity")
    .eq("article_id", article.id)
    .eq("website_id", article.website_id)
    .eq("role", "featured")
    .maybeSingle();
  if (error) return "Could not check the featured image. Try again.";
  if (submitting && !image) return "Add a featured image before submitting for review.";
  try {
    return await featuredImageProblem(db, article, image);
  } catch {
    return "Could not check the featured image. Try again.";
  }
}
