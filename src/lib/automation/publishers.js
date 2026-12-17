import { parse } from "tldts";

// A publisher may appear on several domains, and an unconfigured publisher on several subdomains.
function publisherDomain(url) {
  const { domain, hostname, isIcann, isPrivate } = parse(url, { allowPrivateDomains: true });
  return (isIcann || isPrivate) && domain ? domain : hostname?.replace(/^www\./, "");
}

export function outletCount(pages) {
  const groups = [];
  for (const page of pages) {
    const keys = new Set(["host:" + publisherDomain(page.url)]);
    if (/^(?:www\.)?clinicaltrials\.(?:gov|gg)$/.test(new URL(page.url).hostname)) keys.add("registry:clinicaltrials");
    const name = page.publisher?.trim().toLowerCase().replace(/\s+/g, " ");
    if (name) keys.add("name:" + name);
    if (page.source_id) keys.add("id:" + page.source_id);
    for (let i = groups.length - 1; i >= 0; i--) {
      if ([...keys].some((k) => groups[i].has(k))) {
        for (const key of groups[i]) keys.add(key);
        groups.splice(i, 1);
      }
    }
    groups.push(keys);
  }
  return groups.length;
}
