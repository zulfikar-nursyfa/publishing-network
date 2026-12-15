import { requireUser } from "@/lib/auth";
import { escapeHtml } from "@/lib/publishing/content";
import { loadPreview } from "@/lib/publishing/preview";
import { createClient } from "@/lib/supabase/server";

// The body may contain HTML from editors or AI drafts, so the page runs sandboxed with no scripts.
const CSP =
  "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src https: data:; style-src 'unsafe-inline'";

/** The article as WordPress will receive it: same title, image, content, credit line and sources. */
export async function GET(_request, { params }) {
  const { articleId } = await params;
  await requireUser();
  const supabase = await createClient();
  const { data: article } = await supabase.from("articles").select("*").eq("id", articleId).maybeSingle();
  if (!article) return new Response("Not found", { status: 404 });

  const { data: website } = await supabase
    .from("websites")
    .select("name, language, text_direction, timezone")
    .eq("id", article.website_id)
    .single();
  if (!website) return new Response("Not found", { status: 404 });
  const { content, category, image } = await loadPreview(supabase, article, website.language);
  const imageUrl = image?.src;
  const date = article.published_at
    ? new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: website.timezone }).format(
        new Date(article.published_at),
      )
    : "Not published";

  const html = `<!doctype html>
<html lang="${website.language}" dir="${website.text_direction === "rtl" ? "rtl" : "ltr"}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Preview: ${escapeHtml(article.title)}</title>
<style>
body{margin:0;font:18px/1.7 system-ui,sans-serif;color:#1a1a1a;background:#fff}
.bar{direction:ltr;font-size:13px;padding:10px 16px;background:#fef3c7;border-bottom:1px solid #f59e0b}
main{max-width:720px;margin:0 auto;padding:32px 16px 64px}
h1{font-size:2rem;line-height:1.25;margin:.25em 0}.meta,.excerpt,figcaption{color:#555}.meta{font-size:14px}
img{max-width:100%;height:auto}figure{margin:24px 0}figcaption{font-size:14px}a{color:#1d4ed8}
.pn-image-credit{font-size:14px;color:#666;font-style:italic}
</style></head>
<body>
<div class="bar">Preview of the last saved version (${escapeHtml(article.status.replace("_", " "))}) for ${escapeHtml(website.name)}. The WordPress theme sets the final layout and fonts.</div>
<main>
<div class="meta">${escapeHtml([category?.name, date].filter(Boolean).join(" · "))}</div>
<h1>${escapeHtml(article.title)}</h1>
${article.excerpt ? `<p class="excerpt">${escapeHtml(article.excerpt)}</p>` : ""}
${imageUrl ? `<figure><img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(image.alt ?? "")}">${image.caption ? `<figcaption>${escapeHtml(image.caption)}</figcaption>` : ""}</figure>` : ""}
${content}
</main>
</body>
</html>`;

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": CSP,
      "Cache-Control": "no-store",
    },
  });
}
