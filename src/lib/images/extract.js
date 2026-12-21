import "server-only";
import { MIN_WIDTH, MIN_HEIGHT } from "@/lib/storage/featured-quality";
import { Parser } from "htmlparser2";
import { limits, photoKey, publicUrl } from "./candidate";

const chrome =
  /(?:^|[./_ -])(?:avatar|logo|icon|banner|advert(?:isement)?|ads?|promo|social-share|tracking|pixel|spacer|placeholder|related|author-photo|favicon|masthead|default)(?:[./_ -]|$)/i;
const clean = (s, n = 500) =>
  typeof s === "string"
    ? s
        .replace(/[\p{Cc}\s]+/gu, " ")
        .trim()
        .slice(0, n)
        .toWellFormed()
    : "";
const dimension = (n) => (Number.isSafeInteger(+n) && +n > 0 ? +n : undefined);

// A URL token can contain commas (e.g. ?resize=2048,1186). A separator
// terminates the token or follows the descriptor, never splits a URL in two.
function srcset(value = "") {
  const input = value.slice(0, 8000);
  const tokens = /[^\s,]\S*/g;
  const variants = [];
  let match;
  while (variants.length < 20 && (match = tokens.exec(input))) {
    const url = match[0];
    if (url.endsWith(",")) {
      variants.push([url.replace(/,+$/, "")]);
      continue;
    }
    const end = input.indexOf(",", tokens.lastIndex);
    const descriptor = input.slice(tokens.lastIndex, end < 0 ? input.length : end).trim();
    variants.push([url, descriptor.match(/^(\d+)w$/)?.[1]]);
    if (end < 0) break;
    tokens.lastIndex = end + 1;
  }
  return variants;
}

export function hasLargeVariant(group) {
  return group.variants.some((v) => v.width >= MIN_WIDTH && (v.height == null || v.height >= MIN_HEIGHT));
}

// Only URLs actually present on the page. A guessed "original" can point to a different photograph.
export function pagePhotos(html, article, base) {
  const photos = [];
  function add(values, meta = {}) {
    const variants = new Map();
    for (const [value, w, h] of values) {
      const url = publicUrl(value, base);
      if (!url || chrome.test(new URL(url).pathname) || /gravatar\.com\//i.test(url)) continue;
      const path = new URL(url);
      const [, width, height] = path.pathname.match(/-(\d+)x(\d+)\.\w+$/) ?? [];
      const variant = {
        url,
        width: dimension(w || width || path.searchParams.get("w") || path.searchParams.get("width")),
        height: dimension(h || height),
      };
      if (variant.width < 32 || variant.height < 32) continue;
      if (!variants.has(url)) variants.set(url, variant);
    }
    if (!variants.size || photos.length >= 60) return;
    photos.push({ variants: [...variants.values()], meta });
  }
  function structured(node, depth = 0) {
    if (!node || depth > 6 || photos.length >= 60) return;
    if (Array.isArray(node)) return node.slice(0, 40).forEach((n) => structured(n, depth + 1));
    if (typeof node !== "object") return;
    if (node["@graph"]) structured(node["@graph"], depth + 1);
    if (node.image) structured(node.image, depth + 1);
    if (Array.isArray(node.image)) for (const url of node.image.slice(0, 20)) if (typeof url === "string") add([[url]]);
    if (typeof node.image === "string") add([[node.image]]);
    if (node.contentUrl || node["@type"] === "ImageObject" || (node.url && node.caption))
      add([[node.contentUrl, node.width, node.height], [node.url, node.width, node.height], [node.thumbnailUrl]], {
        caption: node.caption || node.description,
        credit: node.creditText || node.creator?.name || node.author?.name,
        date: node.dateCreated,
      });
  }
  let script = null;
  new Parser({
    onopentag(name, a) {
      if (name === "script" && a.type?.toLowerCase() === "application/ld+json") script = "";
      if (name === "meta" && /^(og:image(?::url|:secure_url)?|twitter:image(?::src)?)$/i.test(a.property || a.name))
        add([[a.content]]);
    },
    ontext(s) {
      if (script !== null && script.length < 100000) script += s.slice(0, 100000);
    },
    onclosetag(name) {
      if (name === "script" && script !== null) {
        try {
          structured(JSON.parse(script));
        } catch {
          /* optional metadata */
        }
        script = null;
      }
    },
  }).end(html);
  const metadata = photos.splice(0);
  let skip = 0,
    figure = null,
    caption = false,
    link = null,
    picture = null;
  new Parser({
    onopentag(name, a) {
      if (skip || /^(nav|aside|footer|script|style|template|svg|button)$/.test(name) || chrome.test(a.class || "")) {
        skip++;
        return;
      }
      if (name === "figure") figure = { text: "", credit: a["data-credit"] };
      if (name === "figcaption") caption = true;
      if (name === "a" && /\.(?:jpe?g|png|webp)(?:\?|$)/i.test(a.href)) link = a.href;
      if (name === "picture") picture = [];
      if (name === "source" && picture && picture.length < 40) picture.push(...srcset(a["data-srcset"] || a.srcset));
      if (name !== "img" || photos.length >= 40) return;
      add(
        [
          [link],
          [a["data-full-url"]],
          [a["data-large-file"]],
          [a["data-original"]],
          [a["data-full"]],
          ...(picture || []),
          ...srcset(a["data-srcset"]),
          ...srcset(a.srcset),
          [a["data-lazy-src"]],
          [a["data-src"]],
          [a.src, a.width, a.height],
        ],
        {
          figure,
          caption: a.alt || a.title,
          credit: a["data-credit"],
          date: a["data-date-created"],
        },
      );
    },
    ontext(s) {
      if (!skip && figure && caption && figure.text.length < 500) figure.text += s.slice(0, 500);
    },
    onclosetag(name) {
      if (skip) {
        skip--;
        return;
      }
      if (name === "figure") figure = null;
      if (name === "figcaption") caption = false;
      if (name === "picture") picture = null;
      if (name === "a") link = null;
    },
  }).end(article);
  const groups = new Map(),
    aliases = new Map();
  for (const { variants, meta } of [...photos, ...metadata]) {
    const keys = variants.map((v) => photoKey(v.url));
    const id = keys.map((k) => aliases.get(k)).find(Boolean) || keys[0];
    const group = groups.get(id) ?? { id, variants: [], caption: "", credit: "", date: "" };
    for (const k of keys) aliases.set(k, id);
    group.caption ||= clean(meta.figure?.text || meta.caption);
    group.credit ||= clean(meta.credit || meta.figure?.credit, 200);
    group.date ||= clean(meta.date, 64);
    group.variants = [...new Map([...group.variants, ...variants].map((v) => [v.url, v])).values()]
      .sort((a, b) => (b.width ?? 1250) - (a.width ?? 1250))
      .slice(0, limits.variants);
    groups.set(id, group);
  }

  return [...groups.values()]
    .sort((a, b) => Number(hasLargeVariant(b)) - Number(hasLargeVariant(a)))
    .slice(0, limits.candidates);
}
