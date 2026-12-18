import "server-only";
import { groundingResults } from "@/lib/ai/gemini";
import { ImageLimit } from "@/lib/ai/image-budget";
import { commonsPhotos } from "./commons";
import { collectEvidence, hostOf, pageKey } from "@/lib/automation/evidence";
import { limits, photoKey, publicUrl } from "./candidate";
import { targetedSearch } from "./brief";

function fromPage(page) {
  const pageUrl = publicUrl(page.url);
  if (!pageUrl || page.pasted) return [];
  const photos = [...(page.photos ?? [])];
  const url = publicUrl(page.image_url);
  if (url && !photos.some((p) => p.variants.some((v) => v.url === url)))
    photos.push({ id: photoKey(url), variants: [{ url }] });
  return photos.map((photo) => ({
    ...photo,
    provider: "web",
    pageUrl,
    title: page.title?.slice(0, 250).toWellFormed(),
    credit: (photo.credit || page.publisher || hostOf(pageUrl)).slice(0, 200).toWellFormed(),
    evidence: page.text?.slice(0, 600).toWellFormed(),
  }));
}

export function webProvider({ read = collectEvidence } = {}) {
  return {
    name: "web",
    test: true,
    paid: false,
    async discover({ context, brief, round, reason, generate, net }) {
      const { story = {}, pages = [], sources = [] } = context;
      const load = async (urls) => {
        const result = await Promise.allSettled(
          urls.slice(0, limits.pages).map((url) => read(url, sources, { ...net, images: true, imageOnly: true })),
        );
        return result.flatMap((r) => (r.value ? [r.value] : []));
      };
      if (round) {
        const response = await generate({
          operation: "search",
          search: true,
          timeoutMs: 22000,
          prompt: targetedSearch(brief, round, reason),
        }).catch((error) => {
          // The normal five-query reservation can be larger than a whole image allowance.
          if (error instanceof ImageLimit && ["PN004", "PN005"].includes(error.code)) return null;
          throw error;
        });
        if (!response) return commonsPhotos(brief, round, net);
        const urls = groundingResults(response).urls.filter((u) => publicUrl(u));
        return (await load(urls)).flatMap(fromPage);
      }
      const source = publicUrl(story.url);
      const known = pages.filter((p) => !p.pasted && publicUrl(p.url));
      const missing = known.filter((p) => !p.photos).map((p) => p.url);
      if (source && !known.some((p) => pageKey(p.url) === pageKey(source))) missing.unshift(source);
      const refreshed = await load(missing);
      const ordered = [...refreshed, ...known]
        .filter((p) => publicUrl(p.url))
        .sort(
          (a, b) =>
            Number(source && pageKey(b.url) === pageKey(source)) - Number(source && pageKey(a.url) === pageKey(source)),
        );
      const groups = ordered.map(fromPage);
      if (source)
        groups.splice(1, 0, fromPage({ ...story, publisher: sources.find((s) => s.id === story.source_id)?.name }));
      // Give galleries a second slot without crowding out every independent source.
      return [...groups.flatMap((g) => g.slice(0, 2)), ...groups.flatMap((g) => g.slice(2))];
    },
    preview: (variant, net) => net.download(variant.url),
    acquire: async (candidate, net, choice) => choice?.file?.bytes ?? net.download(candidate.variants[0].url),
  };
}
