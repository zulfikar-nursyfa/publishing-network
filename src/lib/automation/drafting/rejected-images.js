import { fileIdentity } from "@/lib/storage/article-images";
import { visuallySimilar } from "@/lib/storage/visual-match";

export function rejectedBefore(state, bytes, hashes) {
  if (!state?.rejected_images?.length) return false;
  const identity = fileIdentity(bytes);
  return state.rejected_images.some((prior) => prior.identity === identity || visuallySimilar(prior.hashes, hashes));
}

// Persist only fingerprints, never the rejected bytes or the source's preview.
export function rememberRejected(state, rejected = []) {
  for (const { identity, hashes, asset, originalIdentity } of rejected) {
    state.rejected_images ??= [];
    if (!state.rejected_images.some((item) => item.identity === identity))
      state.rejected_images.push({
        identity,
        hashes,
        ...(asset ? { asset } : {}),
        ...(originalIdentity ? { originalIdentity } : {}),
      });
  }
}
