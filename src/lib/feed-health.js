export function activeFeedErrors(query) {
  return query
    .eq("active", true)
    .not("feed_url", "is", null)
    .not("last_error", "is", null)
    .is("websites.archived_at", null);
}

export function feedErrorAction(error) {
  const status = Number(/^Feed returned HTTP (\d{3})$/i.exec(error)?.[1]);
  if (status === 404 || status === 410)
    return "Replace the feed URL. Clear it if the publisher no longer offers a feed.";
  if (status === 401 || status === 403) return "Use an approved, accessible feed URL or clear the feed URL.";
  if (status === 429 || status >= 500)
    return "Wait for the next scheduled check. If this keeps happening, use another approved feed.";
  return "Check that the URL serves an RSS or Atom feed.";
}
