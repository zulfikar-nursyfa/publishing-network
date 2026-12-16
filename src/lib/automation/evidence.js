import { registryId, readTrial } from "./clinical-trials";
import { allowedByRobots } from "./robots";
import { publishedAt } from "./page-date";
import { botCheckReason, loginPage, pageImage, paywallBlockReason, plainEvidence } from "./page-text";
import { EvidenceError, isFetchableUrl, MAX_BYTES, pageTooLarge, publicRequest } from "./public-fetch";

export { robotsAllows } from "./robots";
export { publishedAt } from "./page-date";
export { pageImage, paywallBlockReason, plainEvidence } from "./page-text";
export { EvidenceError, fetchPublicImage, isFetchableUrl, isPublicIPv4, readResearchResponse } from "./public-fetch";

// Grounded search results are Google redirect links; the destination is checked on the next hop.
export const SEARCH_REDIRECT_HOST = "vertexaisearch.cloud.google.com";

export const hostOf = (url) => new URL(url).hostname.replace(/^www\./, "");

export class ExcludedPublisher extends EvidenceError {}

export function isExcludedPublisher(url, hosts) {
  if (!hosts.length) return false;
  const host = hostOf(url).replace(/\.$/, "");
  return hosts.some((value) => {
    const excluded = value.replace(/\.$/, "");
    return host === excluded || host.endsWith(`.${excluded}`);
  });
}

/** One key per article: tracking parameters and fragments do not make a different page. */
export function pageKey(value) {
  const url = new URL(value);
  for (const name of [...url.searchParams.keys()]) {
    if (/^(utm_|fbclid$|gclid$|mc_)/i.test(name)) url.searchParams.delete(name);
  }
  return `${hostOf(url.href)}${decoded(url.pathname).replace(/\/$/, "")}${url.search}`;
}

/**
 * A home or section page ("/", "/entertainment/", "/emea/en-ae/"): every path part is a plain word or a
 * locale, with no slug or id.
 */
export const isSectionPage = (value) =>
  new URL(value).pathname
    .split("/")
    .filter(Boolean)
    .every((part) => /^(?:\p{L}+|[a-z]{2}[-_][a-z]{2})$/iu.test(decoded(part)));

// "%D8%A7" and "%d8%a7" (or the raw Arabic letter) are the same path.
function decoded(path) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path.toLowerCase();
  }
}

/** Configured source for a page's domain, used for the publisher name and official (primary) status. */
export function sourceForUrl(value, sources) {
  try {
    const host = hostOf(value);
    return sources.find((source) => source.active && hostOf(source.url) === host) ?? null;
  } catch {
    return null;
  }
}

const REDIRECT_STATUSES = [301, 302, 303, 307, 308];
const MAX_REDIRECTS = 3;
const MIN_TEXT_LENGTH = 300;

const ARTICLES = /<article\b[^>]*>([\s\S]*?)<\/article>/gi;
const BODY_CLASS =
  /<\w+\b[^>]*\bclass\s*=\s*["'][^"']*(?:article-body|entry-content|post-content|story-body|article-content)/i;

/**
 * The article part of a page: the <article> with most text (others are teaser cards), else <main>, else the
 * page from its article-body element on, else the whole page.
 */
export function articleHtml(html) {
  const article = [...html.matchAll(ARTICLES)]
    .map((match) => match[1])
    .sort((a, b) => plainEvidence(b).length - plainEvidence(a).length)[0];
  if (article && plainEvidence(article).length >= MIN_TEXT_LENGTH) return article;
  // Every <article> is a short card and the story sits after 85 KB of menus (pressroom.toyota.com, PM review
  // 2 Dec): read without the cards, so related stories' facts stay out, and from the body so menus do not fill the cap.
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1];
  const body = html.search(BODY_CLASS);
  return (main ?? (body >= 0 ? html.slice(body) : html)).replace(ARTICLES, " ");
}

/** Reads one public page: HTTPS only, robots.txt respected, bounded body/time, redirects checked individually. */
export async function collectEvidence(
  value,
  sources,
  { requestImpl = publicRequest, robots = new Map(), excludedHosts = [] } = {},
) {
  const deadline = Date.now() + 20_000;
  let url = new URL(value);

  // Errors name the page that refused (the publisher), not the search redirect that led there.
  try {
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      if (!isFetchableUrl(url.href)) {
        throw new EvidenceError("Only HTTPS pages without credentials or custom ports are read");
      }
      if (isExcludedPublisher(url, excludedHosts)) {
        throw new ExcludedPublisher(`Publisher already tried: ${hostOf(url)}`);
      }
      const trial = registryId(url);
      if (trial) return await readTrial(trial, requestImpl, robots, deadline);
      if (url.hostname !== SEARCH_REDIRECT_HOST && !(await allowedByRobots(url, requestImpl, robots))) {
        throw new EvidenceError(`${url.hostname} does not allow automated reading of this page (robots.txt)`);
      }

      const response = await requestImpl(url, Math.max(1, deadline - Date.now()));
      if (REDIRECT_STATUSES.includes(response.status)) {
        if (!response.headers.location) throw new EvidenceError("Redirect has no destination");
        url = new URL(response.headers.location, url);
        continue;
      }
      if (response.status !== 200) {
        const retryable = response.status === 429 || response.status >= 500;
        throw new EvidenceError(`Page returned HTTP ${response.status}`, retryable);
      }
      if (!/text\/(html|plain)/i.test(response.headers["content-type"] ?? "")) {
        throw new EvidenceError("Page is not HTML or plain text");
      }
      if (Buffer.byteLength(response.body, "utf8") > MAX_BYTES) throw pageTooLarge();

      const article = articleHtml(response.body);
      const accessBlock = paywallBlockReason(response.body, article, url.href);
      if (accessBlock) throw new EvidenceError(accessBlock);
      const text = plainEvidence(article);
      const pageTitle = response.body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? hostOf(url.href);
      const botCheck = botCheckReason(url.href, plainEvidence(pageTitle), text);
      if (botCheck) throw new EvidenceError(botCheck);
      if (loginPage(plainEvidence(pageTitle), text)) throw new EvidenceError("Login page instead of the article");
      if (text.length < MIN_TEXT_LENGTH) throw new EvidenceError("Page has too little readable text");

      const source = sourceForUrl(url.href, sources);
      return {
        url: url.href,
        source_id: source?.id ?? null,
        publisher: source?.name ?? hostOf(url.href),
        title: plainEvidence(pageTitle).slice(0, 250),
        primary: ["newsroom", "government"].includes(source?.kind),
        published_at: publishedAt(response.body, url.href),
        image_url: pageImage(response.body, url.href),
        text,
        accessed_at: new Date().toISOString(),
      };
    }
    throw new EvidenceError("Too many redirects");
  } catch (error) {
    error.url ??= url.href;
    throw error;
  }
}
