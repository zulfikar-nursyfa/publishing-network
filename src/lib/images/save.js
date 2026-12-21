import "server-only";
import {
  downloadArticleImage,
  fileIdentity,
  uploadUnusedFeaturedImage,
  removeArticleImage,
  FEATURED_IMAGE_REUSED,
} from "@/lib/storage/article-images";
import { assetKey } from "./candidate";
import { validateFinal } from "./shortlist";
import { preparePhoto } from "./prepare";
import { screenBatch } from "./screen";

// A free web preview is already the prepared original. Re-fetch and compare on editor save.
// A paid preview is never eligible for storage, even if its dimensions are sufficient.
export async function acquirePhoto(context, provider, net, selection, brief, generate) {
  const { candidate } = selection;
  if (candidate.provider !== provider.name || Boolean(selection.previewOnly) !== Boolean(provider.paid))
    throw Error("Selection provider changed");
  await context.assertControls();
  const acquired = await provider.acquire(candidate, net, selection);
  if (!provider.paid) {
    const item = selection.file ? selection : { ...selection, ...(await preparePhoto(acquired)) };
    if (
      item.identity !== selection.identity ||
      fileIdentity(acquired) !== (selection.file ? selection.identity : item.originalIdentity)
    )
      throw Error("Photo changed");
    // The signed proposal carries the crop verified during screening.
    return { ...item, focal_x: selection.focal_x, focal_y: selection.focal_y };
  }
  if (!acquired.license || !acquired.bytes) throw Error("Missing receipt");
  const item = { candidate, ...(await preparePhoto(acquired.bytes)), license: acquired.license };
  if (item.identity === selection.identity || item.originalIdentity === selection.identity)
    throw Error("Vendor returned the preview");
  await validateFinal(context, item, context.job.state.rejected_images ?? []);
  const { accepted } = await screenBatch(context, brief, [item], generate);
  if (!accepted.length) throw Error("Review licensed original");
  return accepted[0];
}

export async function savePhoto(context, provider, item, rejected, save) {
  const { db, article } = context;
  const { file, identity, hashes } = item;
  await context.assertControls();
  await validateFinal(context, item, rejected);
  const path = await uploadUnusedFeaturedImage(db, article, file);
  let attaching = false;
  try {
    const fields = await verifyUpload(context, provider, item, path);
    await context.assertControls();
    attaching = true;
    const image = await save(fields, hashes);
    return {
      image,
      visual: { path, hashes, identity, asset: fields.provider_asset, originalIdentity: item.originalIdentity },
      warnings: [],
    };
  } catch (error) {
    // An interrupted attachment may have committed. Never remove a possibly active file.
    if (!attaching || error.code === FEATURED_IMAGE_REUSED) await removeArticleImage(db, path).catch(() => false);
    throw error;
  }
}

async function verifyUpload({ db, article }, provider, item, path) {
  const { file, candidate, identity, focal_x, focal_y, alt, license } = item;
  const stored = await downloadArticleImage(db, path);
  if (!stored.bytes.equals(file.bytes)) throw Error("Stored file changed");
  const fields = {
    storage_path: path,
    source_kind: provider.paid ? "licensed" : "press",
    source_url: candidate.pageUrl,
    credit: candidate.credit || new URL(candidate.pageUrl).hostname,
    license: license ?? null,
    caption: candidate.caption || null,
    alt_text: alt,
    focal_x,
    focal_y,
    provider_asset: assetKey(candidate),
    internal_test: Boolean(provider.test),
  };
  // The service-only record also supplies metadata to migration 80's atomic draft insert.
  const { data, error } = await db
    .from("image_provenance")
    .insert({
      website_id: article.website_id,
      article_id: article.id,
      storage_path: path,
      identity,
      original_identity: item.originalIdentity,
      photo_date: candidate.date || null,
      fields,
    })
    .select("fields,identity")
    .single();
  if (error || data?.identity !== identity || Object.keys(fields).some((k) => fields[k] !== data.fields[k]))
    throw Error("Could not verify image metadata");
  return fields;
}
