import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { ImageFileError } from "./image-file";

export const ARTICLE_IMAGE_BUCKET = "article-images";
export const FEATURED_IMAGE_REUSED = "PN001";
export const FEATURED_IMAGE_REUSED_MESSAGE =
  "This featured image is already used on another article. Choose a different image.";

export async function featuredImageUsedElsewhere(db, websiteId, identity) {
  const { data, error } = await db.rpc("featured_image_used_elsewhere", { target_website: websiteId, identity });
  if (error?.code === "PGRST202" || error?.code === "42883")
    throw new ImageFileError(
      "Featured image checks are unavailable. Ask an administrator to verify Supabase migration 73 and reload the schema cache.",
    );
  if (error) throw new ImageFileError(`Could not check featured image reuse: ${error.message}`);
  return data;
}

export const fileIdentity = (bytes) => `file:${createHash("md5").update(bytes).digest("hex")}`;

/** The draft worker can choose another image before uploading an already used file. */
export async function fileAlreadyFeatured(db, article, image) {
  const identity = fileIdentity(image.bytes);
  if (await featuredImageUsedElsewhere(db, article.website_id, identity)) return true;
  const { data, error } = await db
    .from("article_images")
    .select("id")
    .eq("website_id", article.website_id)
    .eq("role", "featured")
    .eq("image_identity", identity)
    .neq("article_id", article.id)
    .limit(1);
  if (error) throw new ImageFileError("Could not verify image uniqueness on this website");
  return data.length > 0;
}

export async function uploadUnusedFeaturedImage(db, article, image) {
  if (await fileAlreadyFeatured(db, article, image)) throw new ImageFileError(FEATURED_IMAGE_REUSED_MESSAGE);
  return uploadArticleImage(db, article, image);
}

/** Stores an image at "<website id>/<article id>/<uuid>.<ext>" (the path the storage policies expect). */
export async function uploadArticleImage(db, article, image) {
  const path = `${article.website_id}/${article.id}/${randomUUID()}.${image.extension}`;
  const { error } = await db.storage
    .from(ARTICLE_IMAGE_BUCKET)
    .upload(path, image.bytes, { contentType: image.contentType, upsert: false });
  if (error)
    throw new ImageFileError(
      error.message === "Bucket not found"
        ? "Image storage is not set up yet. Apply migration 28 before adding images."
        : `Could not upload the image: ${error.message}`,
    );
  return path;
}

export async function removeArticleImage(db, path) {
  if (!path) return true;
  const { error } = await db.storage.from(ARTICLE_IMAGE_BUCKET).remove([path]);
  return !error;
}

/** Downloads a stored image for publishing. Uses the secret-key client. */
export async function downloadArticleImage(db, path) {
  const { data, error } = await db.storage.from(ARTICLE_IMAGE_BUCKET).download(path);
  if (error || !data)
    throw new Error(`Could not read an article image from storage: ${error?.message ?? "missing file"}`);
  return { bytes: Buffer.from(await data.arrayBuffer()), contentType: data.type, filename: path.split("/").pop() };
}
