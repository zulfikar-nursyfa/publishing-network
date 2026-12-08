import { metadataForPage, plainEvidence } from "./page-text";

const PAGE_DATE_FIELDS = ["article:published_time", "datepublished", "pubdate", "publish-date", "dc.date", "date"];
const VISIBLE_DATE =
  /^(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?) \d{1,2}, \d{4}$/i;

function dateValue(value) {
  if (typeof value !== "string") return null;
  // Dates displayed without a time should parse the same way in every server timezone.
  const time = Date.parse(VISIBLE_DATE.test(value) ? `${value} UTC` : value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function attribute(tag, name) {
  return tag.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']+)["']`, "i"))?.[1];
}

function metaDate(html, fields) {
  const tags = [...html.matchAll(/<meta\b[^>]*>/gi)].map(([tag]) => tag);
  for (const field of fields) {
    for (const tag of tags) {
      const key = attribute(tag, "property") ?? attribute(tag, "name") ?? attribute(tag, "itemprop");
      if (key?.toLowerCase() !== field) continue;
      const date = dateValue(attribute(tag, "content"));
      if (date) return date;
    }
  }
  return null;
}

function structuredDate(html, pageUrl) {
  const dates = [];
  for (const [, script] of html.matchAll(
    /<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    let root;
    try {
      root = JSON.parse(script);
    } catch {
      continue;
    }
    const nodes = Array.isArray(root) ? root : [root];
    for (const node of nodes.flatMap((node) => [node, ...[node?.["@graph"]].flat(), node?.mainEntity])) {
      const date = dateValue(node?.datePublished);
      if (!date || ![node["@type"]].flat().some((type) => /(?:Article|BlogPosting|Report)$/.test(type))) continue;
      if (metadataForPage(node, pageUrl, { allowAnonymous: false })) return date;
      if (metadataForPage(node, pageUrl)) dates.push(date);
    }
  }
  return dates.length === 1 ? dates[0] : null;
}

function articleDate(html) {
  const visible = html.replace(/<(aside|footer|nav|script|style|template)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  const main = visible.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ?? visible;
  const article =
    [...main.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].find(([, body]) => /<h1\b/i.test(body))?.[1] ?? main;
  const heading = /<h1\b[^>]*>[\s\S]*?<\/h1>/i.exec(article);
  if (!heading) return null;

  // The main headline identifies the article header. Linked teaser cards can carry their own dates.
  const header = [...article.matchAll(/<header\b[^>]*>([\s\S]*?)<\/header>/gi)].find(([, body]) =>
    /<h1\b/i.test(body),
  )?.[1];
  const withoutLinks = (markup) => markup.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, " ");
  const before = article.slice(Math.max(0, heading.index - 600), heading.index);
  const afterHeading = article.slice(heading.index + heading[0].length);
  const byline = withoutLinks(header ?? `${before}${afterHeading.split(/<(?:p|section|article|h2)\b/i, 1)[0]}`);
  const dates = [...byline.matchAll(/<time\b[^>]*>/gi)].map(([tag]) => tag);
  const published = dates.find((tag) => attribute(tag, "itemprop")?.toLowerCase() === "datepublished");
  const unlabelled = dates.filter((tag) => !attribute(tag, "itemprop"));
  const time = dateValue(attribute(published ?? (unlabelled.length === 1 ? unlabelled[0] : ""), "datetime"));
  const marked = metaDate(byline, ["datepublished"]);
  if (marked || time) return marked ?? time;

  // Some article headers (including OpenAI's) render their date as plain text beside the headline.
  const dateLines = [...withoutLinks(header ?? before).matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    .map(([, content]) => plainEvidence(content))
    .filter((value) => VISIBLE_DATE.test(value));
  return dateLines.length === 1 ? dateValue(dateLines[0]) : null;
}

/** Reads the primary article's publication date from metadata or its headline area. */
export function publishedAt(html, pageUrl) {
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? html.split(/<(?:body|main|article)\b/i, 1)[0];
  return metaDate(head, PAGE_DATE_FIELDS) ?? structuredDate(html, pageUrl) ?? articleDate(html);
}
