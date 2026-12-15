import "server-only";
import { imageCredit, inlineImageIds, toWordPressContent } from "@/lib/publishing/content";
import { ARTICLE_IMAGE_BUCKET } from "@/lib/storage/article-images";

// Both previews use only the saved article and the editor's RLS-scoped client.
// No media uploads, tag creation, publication claims or WordPress post identifiers.
export async function loadPreview(db, article, language, lifetime = 3600) {
  const ids = inlineImageIds(article.body ?? "");
  const scoped = (table, fields) => db.from(table).select(fields).eq("website_id", article.website_id);
  const [sources, category, images] = await Promise.all([
    scoped("article_sources", "url, title, publisher").eq("article_id", article.id).order("accessed_at"),
    article.category_id
      ? scoped("categories", "name, wp_term_id").eq("id", article.category_id).maybeSingle()
      : { data: null },
    scoped("article_images", "*")
      .eq("article_id", article.id)
      .in("role", ids.length ? ["featured", "inline"] : ["featured"]),
  ]);
  if (sources.error || category.error || images.error) throw new Error("Could not read the saved article preview.");
  const featured = images.data.find((row) => row.role === "featured");
  const placed = images.data.filter((row) => row.role === "inline" && ids.includes(row.id));
  const paths = [...new Set([featured, ...placed].map((row) => row?.storage_path).filter(Boolean))];
  const signed = paths.length
    ? await db.storage.from(ARTICLE_IMAGE_BUCKET).createSignedUrls(paths, lifetime)
    : { data: [] };
  const src = (row) => signed.data?.find((entry) => entry.path === row.storage_path)?.signedUrl ?? row.url;
  const credit = (row) => ({ sourceKind: row.source_kind, credit: row.credit });
  const inline = Object.fromEntries(
    placed.map((row) => [row.id, { ...credit(row), src: src(row), altText: row.alt_text, caption: row.caption }]),
  );
  const content = toWordPressContent(
    article.body ?? "",
    sources.data,
    language,
    featured ? credit(featured) : null,
    inline,
  );
  const image = featured
    ? {
        src: src(featured),
        alt: featured.alt_text ?? "",
        caption: featured.caption,
        position: featured.focal_x == null ? null : { x: featured.focal_x, y: featured.focal_y },
      }
    : null;
  return {
    content,
    category: category.data,
    image,
    missingImage: Boolean(featured && !image.src) || ids.some((id) => !inline[id]?.src),
    featuredCredit: featured ? imageCredit(credit(featured), language) : null,
  };
}

export function wordpressPreviewPayload(article, preview) {
  if (preview.missingImage) return null;
  const { image, featuredCredit, content, category } = preview;
  return {
    title: article.title,
    excerpt: article.excerpt ?? "",
    content,
    category: category?.wp_term_id ?? null,
    image: image ? { ...image, caption: [image.caption, featuredCredit].filter(Boolean).join(" — ") } : null,
  };
}
