import "server-only";
import { recordAudit } from "@/lib/audit";
import { inlineImageIds } from "@/lib/publishing/content";
import { checkLivePost } from "@/lib/publishing/live-check";
import { downloadArticleImage } from "@/lib/storage/article-images";
import { featuredImageProblem } from "@/lib/storage/featured-check";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadConnection } from "@/lib/wordpress/connection";

/**
 * PublishStore backed by Supabase using the secret key. Callers must check permissions first.
 * @returns {import("./publish").PublishStore}
 */
export function createSupabasePublishStore() {
  const db = createAdminClient();

  return {
    async claim(articleId, actorId) {
      const { data, error } = await db.rpc("claim_publication", {
        target_article: articleId,
        requester: actorId,
        lock_seconds: 600,
      });
      if (error) throw new Error(`Could not claim publication: ${error.message}`);
      const row = data?.[0];
      return row ? { id: row.id, attemptCount: row.attempt_count, maxAttempts: row.max_attempts } : null;
    },

    async getPublication(articleId) {
      const { data } = await db
        .from("publications")
        .select("status, attempt_count, max_attempts, wp_post_url")
        .eq("article_id", articleId)
        .maybeSingle();
      if (!data) return null;
      return {
        status: data.status,
        attemptCount: data.attempt_count,
        maxAttempts: data.max_attempts,
        wpPostUrl: data.wp_post_url,
      };
    },

    async loadContext(articleId) {
      const { data: article } = await db.from("articles").select("*").eq("id", articleId).maybeSingle();
      if (!article) return null;
      const placedIds = inlineImageIds(article.body);
      const [
        { data: website },
        { data: sources },
        { data: category },
        { data: image, error: imageError },
        { data: placed },
      ] = await Promise.all([
        db.from("websites").select("*").eq("id", article.website_id).single(),
        db.from("article_sources").select("url, title, publisher").eq("article_id", articleId).order("accessed_at"),
        article.category_id
          ? db.from("categories").select("name, wp_term_id").eq("id", article.category_id).maybeSingle()
          : Promise.resolve({ data: null }),
        db.from("article_images").select("*").eq("article_id", articleId).eq("role", "featured").maybeSingle(),
        placedIds.length
          ? db.from("article_images").select("*").eq("article_id", articleId).in("id", placedIds)
          : Promise.resolve({ data: [] }),
      ]);
      if (!website) return null;
      return {
        article: {
          id: article.id,
          websiteId: article.website_id,
          origin: article.origin,
          createdAt: article.created_at,
          copiedFrom: article.copied_from,
          status: article.status,
          title: article.title,
          slug: article.slug,
          excerpt: article.excerpt,
          body: article.body,
          tags: article.tags ?? [],
          originalPublishedAt: article.original_published_at,
          seo: {
            seoTitle: article.seo_title,
            metaDescription: article.meta_description,
            focusKeyword: article.focus_keyword,
          },
        },
        website: {
          id: website.id,
          language: website.language,
          timezone: website.timezone,
          archived: website.archived_at !== null,
        },
        sources: sources ?? [],
        category: category ? { name: category.name, wpTermId: category.wp_term_id } : null,
        image: image ? imageFields(image) : null,
        imageUnavailable: Boolean(imageError),
        inlineImages: (placed ?? []).map(imageFields),
        connection: await loadConnection(website),
      };
    },

    async markSucceeded({ publicationId, articleId, post, publishedAt }) {
      const now = new Date().toISOString();
      const { error: articleError } = await db
        .from("articles")
        .update({
          status: "published",
          wp_post_id: post.id,
          wp_post_url: post.link,
          published_at: publishedAt ?? now,
          unpublished_at: null,
        })
        .eq("id", articleId);
      if (articleError) throw new Error(`Post ${post.id} is live but recording it failed: ${articleError.message}`);

      const { error } = await db
        .from("publications")
        .update({
          status: "succeeded",
          wp_post_id: post.id,
          wp_post_url: post.link,
          completed_at: now,
          locked_until: null,
          last_error: null,
        })
        .eq("id", publicationId);
      if (error) throw new Error(`Post ${post.id} is live but recording it failed: ${error.message}`);
    },

    async markFailed({ publicationId, error }) {
      await db
        .from("publications")
        .update({ status: "failed", last_error: error.slice(0, 2000), locked_until: null })
        .eq("id", publicationId);
    },

    async markUnpublished({ articleId, reason }) {
      const { data, error } = await db
        .from("articles")
        .update({
          status: "unpublished",
          unpublished_at: new Date().toISOString(),
          ...(reason ? { review_note: reason } : {}),
        })
        .eq("id", articleId)
        .eq("status", "published")
        .select("id")
        .maybeSingle();
      if (error) throw new Error(`The post was taken down but recording it failed: ${error.message}`);
      if (!data) return false;
      // Reopen the finished publication so a corrected, re-approved article can be published again.
      await db
        .from("publications")
        .update({ status: "pending", attempt_count: 0, completed_at: null, last_error: null, locked_until: null })
        .eq("article_id", articleId);
      return true;
    },

    async checkLive(articleId, url) {
      const result = await checkLivePost(url);
      await db.from("publications").update({ live_check: result }).eq("article_id", articleId);
      return result;
    },

    async loadImageFile(image) {
      return downloadArticleImage(db, image.storagePath);
    },

    async imageProblem({ article, image, imageUnavailable }) {
      if (imageUnavailable) throw new Error("Could not load the featured image. Try again.");
      return featuredImageProblem(
        db,
        { id: article.id, website_id: article.websiteId, origin: article.origin, copied_from: article.copiedFrom },
        image && { id: image.id, storage_path: image.storagePath, image_identity: image.identity },
      );
    },

    async markImageUploaded(imageId, wpMediaId) {
      const { error } = await db.from("article_images").update({ wp_media_id: wpMediaId }).eq("id", imageId);
      if (error)
        throw new Error(`Image uploaded to WordPress (media ${wpMediaId}) but recording it failed: ${error.message}`);
    },

    async audit({ websiteId, actorId, action, articleId, details }) {
      await recordAudit({ action, entityType: "article", entityId: articleId, websiteId, actorId, details });
    },
  };
}

/** @returns {import("./publish").FeaturedImage} */
function imageFields(row) {
  return {
    id: row.id,
    storagePath: row.storage_path,
    identity: row.image_identity,
    wpMediaId: row.wp_media_id,
    position: row.focal_x == null ? null : { x: row.focal_x, y: row.focal_y },
    altText: row.alt_text,
    caption: row.caption,
    credit: row.credit,
    sourceKind: row.source_kind,
  };
}
