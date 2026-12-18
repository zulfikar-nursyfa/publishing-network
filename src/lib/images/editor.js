import "server-only";
import { encryptSecret, decryptSecret } from "@/lib/crypto";
import { stageFeaturedCheck } from "@/lib/storage/featured-index";
import { acquirePhoto, savePhoto } from "./save";
import { network } from "./network";

export function eligible(article, image, status) {
  return (
    article &&
    !article.private &&
    !article.approved_at &&
    !article.wp_post_id &&
    !article.published_at &&
    ["draft", "in_review", "rejected"].includes(article.status) &&
    !image?.wp_media_id &&
    !["queued", "running"].includes(status)
  );
}

export function editorSnapshot({ user, article, current }, mode) {
  return {
    actor: user.id,
    website: article.website_id,
    id: article.id,
    version: article.version,
    status: article.status,
    image: current?.id ?? null,
    updated: current?.updated_at ?? null,
    mode,
  };
}

export const seal = (snapshot, data, key) =>
  encryptSecret(JSON.stringify({ snapshot, expires: Date.now() + 600000, ...data }), key);
export function openSelection(token, snapshot, key) {
  if (typeof token !== "string" || token.length > 250000 || token.split(".").length !== 4)
    throw Error("Invalid selection");
  const decoded = JSON.parse(decryptSecret(token, key));
  if (decoded.expires <= Date.now() || JSON.stringify(decoded.snapshot) !== JSON.stringify(snapshot))
    throw Error("Selection expired or article changed");
  return decoded;
}

export async function commitAlternative(context, config, choice, generate, net = network()) {
  const { db, supabase, article, current, job } = context;
  const { selection, brief } = choice;
  const { provider, warning } = config;
  if (
    warning ||
    !provider ||
    provider.name !== selection?.candidate.provider ||
    !eligible(article, current, job.status)
  )
    throw Error("Unavailable");
  const item = await acquirePhoto(context, provider, net, selection, brief, generate);
  return savePhoto(context, provider, item, job.state.rejected_images ?? [], async (fields, hashes) => {
    await stageFeaturedCheck(db, article, fields.storage_path, hashes);
    const { data, error } = await supabase.rpc("select_image_alternative", {
      target_website: article.website_id,
      target_article: article.id,
      expected_version: article.version,
      expected_status: article.status,
      expected_image: current?.id ?? null,
      expected_update: current?.updated_at ?? null,
      chosen_path: fields.storage_path,
    });
    if (error || !data) throw Error("Selection not confirmed");
    return { ...fields, id: data };
  });
}
