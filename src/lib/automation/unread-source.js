/**
 * Sources Re-check could not read (HTTP 403, bot checks, too little text). A reviewer can paste the page's
 * text, which then stands in for the page the way a page read before does (PM review 3 Dec). Plain module:
 * the warning list's form uses it too.
 */
export const UNREAD_SOURCE = "Re-check could not read ";
export const MIN_PASTED = 200;
export const MAX_PASTED = 20_000;

/** The source URL a "Re-check could not read" warning names, else null. */
export function unreadSource(warning) {
  const end = warning.indexOf(": ", UNREAD_SOURCE.length);
  return warning.startsWith(UNREAD_SOURCE) && end > 0 ? warning.slice(UNREAD_SOURCE.length, end) : null;
}

/** An evidence page from text a reviewer copied from `url`; image_url is set so Re-check reuses it unread. */
export function pastedPage(url, text, now = new Date()) {
  const host = new URL(url).hostname.replace(/^www\./, "");
  return {
    url,
    source_id: null,
    publisher: host,
    title: host,
    primary: false,
    published_at: null,
    image_url: null,
    text: text.replace(/\s+/g, " ").trim(),
    accessed_at: now.toISOString(),
    pasted: true,
  };
}
