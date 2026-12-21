import "server-only";
import { GeminiError, groundingResults } from "@/lib/ai/gemini";
import { IMAGE_SEARCH_MODEL, ImageLimit } from "@/lib/ai/image-budget";
import { commonsPhotos } from "./commons";
import { collectEvidence, hostOf, pageKey } from "@/lib/automation/evidence";
import { limits, photoKey, publicUrl } from "./candidate";
import { allowedByRobots } from "@/lib/automation/robots";
import { hasLargeVariant } from "./extract";
import { parseFeed } from "@/lib/automation/feed";
import { targetedSearch } from "./brief";

function fromPage(page) {
  const pageUrl = publicUrl(page.url);
  if (!pageUrl || page.pasted) return [];
  const photos = [...(page.photos ?? [])];
  const url = publicUrl(page.image_url);
  if (url && !photos.some((p) => p.variants.some((v) => v.url === url)))
    photos.push({ id: photoKey(url), variants: [{ url }] });
  // A publisher may list thumbnails before its full-size Open Graph photo.
  const priority = (photo) => {
    if (hasLargeVariant(photo)) return 2;
    return Number(photos.length > 2 && photo.variants.some((v) => v.url === url));
  };
  photos.sort((a, b) => priority(b) - priority(a));
  return photos.map((photo) => ({
    ...photo,
    provider: "web",
    pageUrl,
    title: page.title?.slice(0, 250).toWellFormed(),
    credit: (photo.credit || page.publisher || hostOf(pageUrl)).slice(0, 200).toWellFormed(),
    evidence: page.text?.slice(0, 600).toWellFormed(),
  }));
}

// Search public topic feeds alongside Commons. Recheck older coverage only for
// pictures, never as article evidence. The page reader still enforces access rules.
async function publicPhotos(context, brief, round, net, load) {
  const tag = (brief.searches[round - 1] || brief.subject)
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
    ?.slice(0, 6)
    .join("-");
  async function topics() {
    if (!tag) return [];
    const url = new URL("https://wordpress.com/tag/" + encodeURIComponent(tag) + "/feed/");
    if (!(await allowedByRobots(url, net.requestImpl, net.robots))) return [];
    const response = await net.requestImpl(url, 4000, "application/rss+xml,application/xml");
    if (response.status !== 200) return [];
    return parseFeed(response.body)
      .map((item) => publicUrl(item.url))
      .filter(Boolean);
  }
  const older = (context.job.state.skipped_pages ?? [])
    .filter((page) => /^Published .*before this story/.test(page.reason))
    .map((page) => publicUrl(page.url))
    .filter(Boolean);
  // Loading pages and resolving all Commons files concurrently can exhaust
  // the per-lease byte allowance before the publisher even responds.
  const links = await topics().catch(() => []);
  const urls = [...new Set([...(round === 1 ? older : []), ...links])];
  const found = await load(urls);
  const groups = found.map(fromPage);
  const commons = await commonsPhotos(brief, round, net).catch(() => []);
  return [...groups.flatMap((group) => group.slice(0, 1)), ...commons, ...groups.flatMap((group) => group.slice(1))];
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
          model: IMAGE_SEARCH_MODEL,
          operation: "search",
          search: true,
          timeoutMs: 22000,
          prompt: targetedSearch(brief, round, reason),
        }).catch((error) => {
          // Some projects lack access to the fixed-price model. Never retry on a per-query model.
          if (error instanceof GeminiError && /HTTP (403|404|429)/.test(error.message)) return null;
          if (error instanceof ImageLimit && ["PN004", "PN005"].includes(error.code)) return null;
          throw error;
        });
        if (!response) return publicPhotos(context, brief, round, net, load);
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
