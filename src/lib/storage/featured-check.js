import "server-only";
import { currentImageCheck } from "./featured-index";
import { hasVisualMatch } from "./visual-match";

export const UNDERSIZED_IMAGE = "Replace the featured image with a still image of at least 1200×675 pixels.";

// Call only after authorizing the article. Exact matches include every website,
// even those outside the editor's assignments. Never disclose the other article.
export async function featuredImageProblem(db, article, image) {
  if (!image) {
    // Syndicated copies intentionally omit the original site's featured image.
    return article.origin === "automated" && !article.copied_from ? "Add a featured image." : null;
  }
  if (!image.image_identity) return "Choose a featured image that can be checked for reuse.";
  const match = await db
    .from("article_images")
    .select("id")
    .eq("role", "featured")
    .eq("image_identity", image.image_identity)
    .neq("article_id", article.id)
    .limit(1);
  if (match.error) throw new Error("Could not verify image uniqueness. Try again.");
  const reused = match.data.length > 0;
  const check = image.storage_path ? await currentImageCheck(db, article, image) : null;
  const similar = !reused && check && (await hasVisualMatch(db, article, check.hashes));
  if (check && !check.size_ok) {
    if (reused) return `${UNDERSIZED_IMAGE} This image is also reused on another article.`;
    if (similar) return `${UNDERSIZED_IMAGE} Another article also uses a similar image.`;
    return UNDERSIZED_IMAGE;
  }
  if (reused) return "Replace the reused featured image.";
  if (similar) return "Replace the featured photo. Another article uses a similar image.";
  return null;
}
