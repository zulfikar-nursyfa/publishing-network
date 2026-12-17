import "server-only";
import { featuredImageProblem } from "@/lib/storage/featured-check";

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
    .select("id,storage_path,image_identity")
    .eq("article_id", article.id)
    .eq("website_id", article.website_id)
    .eq("role", "featured")
    .maybeSingle();
  if (error) return "Could not check the featured image. Try again.";
  try {
    return await featuredImageProblem(db, article, image);
  } catch {
    return "Could not check the featured image. Try again.";
  }
}
