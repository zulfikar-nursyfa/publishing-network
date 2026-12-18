import "server-only";
import { downloadArticleImage } from "./article-images";
import { featuredDimensions } from "./featured-quality";
import { visualHashes } from "./visual-match";

// Only use a service client for these reads. Never send storage paths or
// fingerprints from another site to editors or external services.
export async function readFeaturedFile(db, image, download = downloadArticleImage) {
  const [websiteId, articleId, filename, ...extra] = image.storage_path.split("/");
  if (
    websiteId !== image.website_id ||
    articleId !== image.article_id ||
    extra.length ||
    !/^[\w-]+\.(?:jpe?g|webp|png)$/i.test(filename)
  )
    throw new Error("Invalid article image path");
  return download(db, image.storage_path);
}

async function inspectFile(db, image, download) {
  const { bytes } = await readFeaturedFile(db, image, download);
  const { sizeOk } = await featuredDimensions(bytes);
  return { hashes: await visualHashes(bytes), size_ok: sizeOk };
}

export async function currentImageCheck(db, article, image, download = downloadArticleImage) {
  const { data, error } = await db
    .from("featured_image_index")
    .select("hashes,size_ok")
    .eq("website_id", article.website_id)
    .eq("article_id", article.id)
    .eq("id", image.id)
    .eq("storage_path", image.storage_path)
    .maybeSingle();
  if (error || !data) throw new Error("Could not verify the current featured image");
  // An editor can approve or publish while the background scan is catching up.
  return data.hashes
    ? data
    : inspectFile(db, { ...image, website_id: article.website_id, article_id: article.id }, download);
}

// Small batches keep memory bounded. Defer broken files so one bad object
// cannot hold up the rest of the queue.
export async function indexFeaturedImages(db, download = downloadArticleImage) {
  const { data, error } = await db
    .from("featured_image_index")
    .select("id,article_id,website_id,storage_path")
    .eq("needs_check", true)
    .order("approved", { ascending: false })
    .order("id")
    .limit(12);
  if (error) throw new Error("Could not load featured images to check");
  let deferred = 0;
  for (let start = 0; start < data.length; start += 3) {
    await Promise.all(
      data.slice(start, start + 3).map(async (image) => {
        let result;
        try {
          result = { ...(await inspectFile(db, image, download)), retry_after: null };
        } catch {
          deferred++;
          result = { hashes: null, size_ok: null, retry_after: new Date(Date.now() + 3600000).toISOString() };
        }
        const { error: saveError } = await db.from("featured_image_checks").upsert({
          image_id: image.id,
          website_id: image.website_id,
          storage_path: image.storage_path,
          ...result,
        });
        // Deletion while the file was downloading needs no retry.
        if (saveError && saveError.code !== "23503") throw new Error("Could not save featured image checks");
      }),
    );
  }
  return { checked: data.length - deferred, deferred };
}

// Stage immediately before attachment, including on a resumed create_article
// lease. Migration 79 rechecks similarity under a lock and indexes the winner.
export async function stageFeaturedCheck(db, article, path, hashes) {
  const { error } = await db.from("featured_image_candidates").upsert({
    website_id: article.website_id,
    article_id: article.id,
    storage_path: path,
    hashes,
    staged_at: new Date().toISOString(),
  });
  if (error) throw new Error("Could not prepare the featured image check. Try again.");
}

export async function stageFeaturedOption(db, article, option) {
  const check = await inspectFile(
    db,
    { ...option, website_id: article.website_id, article_id: article.id },
    downloadArticleImage,
  );
  if (!check.size_ok) throw new Error("Choose an image at least 1200×675 pixels.");
  await stageFeaturedCheck(db, article, option.storage_path, check.hashes);
}
