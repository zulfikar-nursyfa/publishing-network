import "server-only";
import { MIN_WIDTH, MIN_HEIGHT } from "@/lib/storage/featured-quality";
import { MAX_BYTES } from "@/lib/automation/public-fetch";
import { allowedByRobots } from "@/lib/automation/robots";
import { plainEvidence } from "@/lib/automation/page-text";
import { limits, photoKey, publicUrl } from "./candidate";

const base = "https://api.wikimedia.org/core/v1/commons/";
async function read(net, path) {
  const url = new URL(base + path);
  if (!(await allowedByRobots(url, net.requestImpl, net.robots))) throw Error("Blocked by robots");
  const response = await net.requestImpl(url, 5000, "application/json");
  if (response.status !== 200) throw Error("Image search unavailable");
  return JSON.parse(response.body);
}

// When a grounded request cannot be reserved, use one unmetered catalog search.
// Only the existing public brief goes to the catalog. All normal photo checks still apply.
export async function commonsPhotos(brief, round, net) {
  const query = (round === 1 ? brief.subject : brief.searches[round - 1] || brief.aliases)
    .replace(/[^\p{L}\p{N} -]/gu, " ")
    .trim()
    .slice(0, 100);
  if (!query) return [];
  const params = new URLSearchParams({ q: query + " filetype:bitmap", limit: String(limits.candidates) });
  const { pages } = await read(net, "search/page?" + params);
  const matches = pages.filter((p) => /^File:.+\.(jpe?g|webp|png)$/i.test(p?.key)).slice(0, limits.pages);
  const files = await Promise.allSettled(
    matches.map(async (page) => {
      const info = await read(net, "file/" + encodeURIComponent(page.key));
      const pageUrl = publicUrl(info.file_description_url, base);
      const url = publicUrl(info.original?.url, base);
      if (
        !pageUrl ||
        !url ||
        info.original.size > MAX_BYTES ||
        Math.max(info.original.width, info.original.height) < MIN_WIDTH ||
        Math.min(info.original.width, info.original.height) < MIN_HEIGHT ||
        new URL(pageUrl).hostname !== "commons.wikimedia.org" ||
        new URL(url).hostname !== "upload.wikimedia.org"
      )
        return null;
      return {
        provider: "web",
        id: photoKey(url),
        pageUrl,
        variants: [{ url, width: info.original.width, height: info.original.height }],
        title: info.title?.slice(0, 250).toWellFormed(),
        credit: "Wikimedia Commons",
        evidence: plainEvidence(page.excerpt || "")
          .slice(0, 600)
          .toWellFormed(),
      };
    }),
  );
  return files.flatMap((f) => (f.value ? [f.value] : []));
}
