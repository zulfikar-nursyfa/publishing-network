"use server";

import { z } from "zod";
import { requireWebsite } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { createClient } from "@/lib/supabase/server";
import { loadPreview, wordpressPreviewPayload } from "@/lib/publishing/preview";
import { assertAllowedWordPressUrl, loadConnection } from "@/lib/wordpress/connection";
import { createWordPressClient, WordPressError } from "@/lib/wordpress/client";

export async function prepareWordPressPreview(websiteId, articleId) {
  const { website, user } = await requireWebsite(websiteId);
  if (!z.uuid().safeParse(articleId).success) return { error: "Article not found." };
  if (website.archived_at || !website.wp_base_url || assertAllowedWordPressUrl(website.wp_base_url))
    return { error: "Check the WordPress connection in website settings." };
  const db = await createClient();
  const { data: article } = await db
    .from("articles")
    .select("id, website_id, category_id, title, excerpt, body")
    .eq("website_id", website.id)
    .eq("id", articleId)
    .maybeSingle();
  if (!article) return { error: "Article unavailable on this website. Reload and try again." };
  if (!article.title?.trim()) return { error: "Save a title before opening the preview." };
  try {
    const connection = await loadConnection(website);
    if (!connection) return { error: "Connect WordPress in website settings first." };
    const wordpress = createWordPressClient(connection);
    const preview = await loadPreview(db, article, website.language, 600);
    const snapshot = wordpressPreviewPayload(article, preview);
    if (!snapshot) return { error: "A saved image could not be loaded. Check the article images and try again." };
    const result = await wordpress.preparePreview(snapshot);
    await recordAudit({
      action: "article.wordpress_preview",
      websiteId: website.id,
      entityType: "article",
      entityId: article.id,
      actorId: user.id,
    });
    return result;
  } catch (error) {
    return {
      error:
        error instanceof WordPressError
          ? error.message
          : "Could not prepare the WordPress preview. Check the connection and try again.",
    };
  }
}
