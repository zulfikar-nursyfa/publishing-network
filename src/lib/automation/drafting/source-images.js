import "server-only";
import { featuredPreview, MIN_HEIGHT, MIN_WIDTH } from "@/lib/storage/featured-quality";
import { matchingPhotos, visualHashes, visuallySimilar } from "@/lib/storage/visual-match";
import { rejectedBefore } from "./rejected-images";
import { fileAlreadyFeatured, fileIdentity } from "@/lib/storage/article-images";
import { photoScreenRequest } from "./photo-screen";
import { generateForJob } from "@/lib/ai/usage";
import { sniffImage } from "@/lib/storage/image-file";
import { MAX_ARTICLE_IMAGE_BYTES } from "@/lib/validation";
import { fetchPublicImage, isFetchableUrl, pageKey, sourceForUrl } from "../evidence";

// One feed and up to seven evidence pages. Keep the screening call and concurrent downloads bounded.
const MAX_CANDIDATES = 8;
const SCREEN_LIMIT = 4;
const GENERIC =
  /(?:^|[./_-])(?:avatar|logo|rss|feed-icon|icon|banner|disclaimer|masthead|newspaper|watermark|advert(?:isement)?|placeholder|default|favicon|promo|og|og-image|social-share)(?:[./_-]|$)/i;

// Skip obvious thumbnails before they use up a download slot. Check the actual bytes below too.
function usableUrl(value) {
  if (!isFetchableUrl(value)) return false;
  const url = new URL(value);
  if (/(^|\.)gravatar\.com$/i.test(url.hostname) || GENERIC.test(url.pathname)) return false;
  const [, w, h] = url.pathname.match(/-(\d+)x(\d+)\.\w+$/i) ?? [];
  const width = url.searchParams.get("w") || url.searchParams.get("width") || w;
  const height = url.searchParams.get("h") || url.searchParams.get("height") || h;
  return !(Number(width) < MIN_WIDTH || Number(height) < MIN_HEIGHT);
}

/** Preserve the credit and attribution of the page that actually supplied the picture. */
export function imageCandidates(story, sources, pages = []) {
  const feed = sources.find((source) => source.id === story.source_id);
  const choices = [{ url: story.image_url, credit: feed?.name, pageUrl: story.url, source: feed }];
  const storyKey = URL.canParse(story.url) && pageKey(story.url);
  for (const page of pages) {
    if (!page.image_url) continue;
    const choice = {
      url: page.image_url,
      credit: page.publisher,
      pageUrl: page.url,
      source: sourceForUrl(page.url, sources),
    };
    // The feed can be a thumbnail. Give the article's own photo a slot even when other evidence ranks first.
    if (choice.url !== story.image_url && storyKey && URL.canParse(page.url) && pageKey(page.url) === storyKey)
      choices.unshift(choice);
    else choices.push(choice);
  }
  const unique = new Map();
  for (const choice of choices) {
    if (usableUrl(choice.url) && !unique.has(choice.url)) unique.set(choice.url, choice);
  }
  return [...unique.values()].slice(0, MAX_CANDIDATES);
}

async function readCandidate(candidate, download) {
  const file = sniffImage(await download(candidate.url));
  if (!file || file.bytes.length > MAX_ARTICLE_IMAGE_BYTES) return null;
  return { candidate, file, preview: await featuredPreview(file.bytes) };
}

export async function screenPhotos(context, choices, generate = generateForJob) {
  const { db, job, worker, assertControls } = context;
  const { choice, requires_photo, alt_text } = await generate(db, job, worker, {
    ...(await photoScreenRequest(context, choices)),
    assertControls,
  });
  const selected = choices[choice - 1];
  if (selected?.source_kind === "ai_generated" && context.includeCard && !requires_photo) {
    if (
      !alt_text?.trim() ||
      alt_text.trim() === context.draft.title ||
      !(context.website.language === "ar" ? /\p{Script=Arabic}/u : /[a-z]/i).test(alt_text)
    )
      return null;
    return { ...selected, alt_text: alt_text.trim() };
  }
  // Older jobs can reach image replacement without the new verification flag.
  if (selected && !(requires_photo && selected.source_kind === "ai_generated")) return selected;
  if (!requires_photo && choices[0].source_kind === "ai_generated") return null;
  const error = new Error("No source image clearly illustrates this article");
  error.requiresPhoto = requires_photo;
  error.rejected = choices
    .filter((item) => item.file)
    .map(({ file, hashes }) => ({ identity: fileIdentity(file.bytes), hashes }));
  throw error;
}

/** Check the actual files for reuse before ranking so a duplicate never crowds out a usable alternative. */
export async function selectSourceImage(
  context,
  candidates,
  { download = fetchPublicImage, generate = generateForJob, used = fileAlreadyFeatured, similar = matchingPhotos } = {},
) {
  const available = candidates.filter(
    ({ url }) => !context.job?.state?.rejected_images?.some((item) => item.identity === `url:${url}`),
  );
  // A rejected or already featured file must not consume one of the four screening slots.
  const choices = [];
  for (let start = 0; start < available.length && choices.length < SCREEN_LIMIT; start += SCREEN_LIMIT) {
    const batch = available.slice(start, start + SCREEN_LIMIT);
    const results = await Promise.allSettled(batch.map((candidate) => readCandidate(candidate, download)));
    const shortlist = [];
    for (const { value } of results) {
      if (!value || (await used(context.db, context.article, value.file))) continue;
      const hashes = await visualHashes(value.file.bytes);
      if (rejectedBefore(context.job?.state, value.file.bytes, hashes)) continue;
      shortlist.push({ ...value, hashes });
    }
    const duplicates = await similar(
      context.db,
      context.article,
      shortlist.map((item) => item.hashes),
    );
    for (const item of shortlist) {
      if (duplicates.has(item.hashes)) continue;
      if (
        choices.some((other) => other.file.bytes.equals(item.file.bytes) || visuallySimilar(other.hashes, item.hashes))
      )
        continue;
      choices.push(item);
      if (choices.length === SCREEN_LIMIT) break;
    }
  }
  if (!choices.length)
    throw new Error(`No unused landscape PNG, JPEG or WebP at least ${MIN_WIDTH}×${MIN_HEIGHT} and under 3 MB`);
  return screenPhotos(context, choices, generate);
}
