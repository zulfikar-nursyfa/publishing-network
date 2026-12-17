import "server-only";
import { hasVisualMatch } from "@/lib/storage/visual-match";

// The caller must already have access to the article. Use a server client so
// reuse checks include sites outside the reviewer's assignments. Never return
// the identity, URL or title of the other article.
export async function approvalProblem(db, article) {
  if (article.origin === "automated") {
    if (!article.category_id) return "Choose a category before approving this draft.";
    const category = await db
      .from("categories")
      .select("id")
      .eq("website_id", article.website_id)
      .eq("id", article.category_id)
      .is("archived_at", null)
      .maybeSingle();
    if (category.error || !category.data) return "Check that this draft has an active category on this website.";
  }
  const { data: image, error } = await db
    .from("article_images")
    .select("storage_path,image_identity")
    .eq("article_id", article.id)
    .eq("website_id", article.website_id)
    .eq("role", "featured")
    .maybeSingle();
  if (error) return "Could not check the featured image. Try again.";
  if (!image) return article.origin === "automated" ? "Add a featured image before approving this draft." : null;
  if (!image.image_identity) return "Choose a featured image that can be checked for reuse.";
  const match = await db
    .from("article_images")
    .select("id")
    .eq("role", "featured")
    .eq("image_identity", image.image_identity)
    .neq("article_id", article.id)
    .limit(1);
  if (match.error) return "Could not verify image uniqueness. Try again.";
  if (match.data.length) return "Replace the reused featured image before approving this article.";
  if (image.storage_path && article.origin === "automated") {
    const job = await db
      .from("jobs")
      .select("visual:state->featured_visual")
      .eq("website_id", article.website_id)
      .eq("article_id", article.id)
      .maybeSingle();
    if (job.error) return "Could not verify image similarity. Try again.";
    const visual = job.data?.visual;
    if (visual?.path === image.storage_path) {
      try {
        if (await hasVisualMatch(db, article, visual.hashes))
          return "Replace the similar featured photo before approving this article.";
      } catch {
        return "Could not verify image similarity. Try again.";
      }
    }
  }
  return null;
}
