import "server-only";
import { fileAlreadyFeatured } from "@/lib/storage/article-images";
import { matchingPhotos, visuallySimilar } from "@/lib/storage/visual-match";
import { assetKey, limits, photoKey } from "./candidate";
import { preparePhoto } from "./prepare";

export function fingerprint(item) {
  return {
    identity: item.identity,
    originalIdentity: item.originalIdentity,
    hashes: item.hashes,
    asset: assetKey(item.candidate),
  };
}
function duplicate(item, prior) {
  const { identity, originalIdentity, hashes, asset } = fingerprint(item);
  return prior.some(
    (p) =>
      p.asset === asset ||
      [identity, originalIdentity].includes(p.identity) ||
      [identity, originalIdentity].includes(p.originalIdentity) ||
      visuallySimilar(hashes, p.hashes),
  );
}

export async function readChoice(candidate, provider, net) {
  let reason = "download";
  for (const variant of candidate.variants) {
    try {
      const bytes = await provider.preview(variant, net);
      const file = await preparePhoto(bytes, { previewOnly: provider.paid });
      return { ...file, candidate: { ...candidate, variants: [variant] } };
    } catch (error) {
      if (["format", "undersized", "optimisation", "Blocked by robots"].includes(error.message)) reason = error.message;
    }
  }
  return { reason, candidate };
}

export async function shortlist(context, provider, net, queue, rejected, log) {
  const { db, article, current } = context;
  const choices = [];
  const known = [...rejected];
  if (current) known.push({ identity: current.image_identity, asset: current.provider_asset, hashes: current.hashes });
  // Compare legacy URL-only records too. No visual coverage is implied for them.
  const urls = await db.rpc("used_image_urls", { candidates: queue.flatMap((c) => c.variants.map((v) => v.url)) });
  if (urls.error) throw Error("Image identity check unavailable");
  const blocked = new Set((urls.data ?? []).map((value) => photoKey(value)));
  const keys = queue.map(assetKey);
  const { data, error } = await db
    .from("article_images")
    .select("provider_asset")
    .eq("role", "featured")
    .in("provider_asset", keys);
  if (error) throw Error("Image check unavailable");
  if (provider.paid) {
    const reservations = await db
      .from("image_acquisitions")
      .select("asset_id")
      .eq("provider", provider.name)
      .in(
        "asset_id",
        queue.map((c) => c.id),
      );
    if (reservations.error) throw Error("Reservation check unavailable");
    for (const row of reservations.data) known.push({ asset: provider.name + ":" + row.asset_id });
  }
  for (const row of data) known.push({ asset: row.provider_asset });
  while (queue.length && choices.length < limits.batch) {
    const batch = queue.splice(0, limits.batch - choices.length).filter((c) => {
      if (
        !c.variants.some((v) => blocked.has(photoKey(v.url))) &&
        !known.some((p) => p.asset === assetKey(c) || c.variants.some((v) => p.identity === "url:" + v.url))
      )
        return true;
      log("duplicate", c);
      return false;
    });
    const results = await Promise.all(batch.map((c) => readChoice(c, provider, net)));
    const ready = results.filter((r) => !r.reason);
    const originalIds = ready.filter((r) => r.identity !== r.originalIdentity).map((r) => r.originalIdentity);
    if (originalIds.length) {
      const used = await db
        .from("article_images")
        .select("image_identity")
        .eq("role", "featured")
        .in("image_identity", originalIds);
      if (used.error) throw Error("Image identity check unavailable");
      known.push(...used.data.map((row) => ({ identity: row.image_identity })));
    }
    const similar = await matchingPhotos(
      db,
      article,
      ready.map((r) => r.hashes),
    );
    for (const item of results) {
      if (item.reason) {
        log(item.reason, item.candidate);
        continue;
      }
      if (duplicate(item, known) || similar.has(item.hashes) || (await fileAlreadyFeatured(db, article, item.file))) {
        log("duplicate", item.candidate);
        continue;
      }
      choices.push(item);
      known.push(fingerprint(item));
    }
  }
  return choices;
}

export async function validateFinal(context, item, rejected) {
  const { article, db, current } = context;
  if (
    item.previewOnly ||
    duplicate(
      item,
      current
        ? [...rejected, { identity: current.image_identity, asset: current.provider_asset, hashes: current.hashes }]
        : rejected,
    ) ||
    (await fileAlreadyFeatured(db, article, item.file)) ||
    (await matchingPhotos(db, article, [item.hashes])).size
  )
    throw Error("duplicate");
}
