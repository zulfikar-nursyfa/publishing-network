"use server";

import { revalidatePath } from "next/cache";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireWebsite } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { generateForEditor } from "@/lib/ai/editor";
import { textModelFor } from "@/lib/automation/drafting/context";
import { currentImageCheck } from "@/lib/storage/featured-index";
import { resolveProvider } from "@/lib/images/providers";
import { discoveryStep, proposal } from "@/lib/images/pipeline";
import { commitAlternative, editorSnapshot, eligible, openSelection, seal } from "@/lib/images/editor";
import { collectEvidence } from "@/lib/automation/evidence";
import { network } from "@/lib/images/network";

async function load(websiteId, articleId) {
  const { website, user } = await requireWebsite(websiteId);
  if (!z.uuid().safeParse(articleId) || website.archived_at) return null;
  const supabase = await createClient();
  const scoped = (table, fields) => supabase.from(table).select(fields).eq("website_id", websiteId);
  const [a, i, j] = await Promise.all([
    scoped(
      "articles",
      "id,website_id,status,title,excerpt,sensitive,version,private,wp_post_id,published_at,approved_at",
    )
      .eq("id", articleId)
      .maybeSingle(),
    scoped("article_images", "id,updated_at,storage_path,image_identity,wp_media_id,provider_asset")
      .eq("article_id", articleId)
      .eq("role", "featured")
      .maybeSingle(),
    scoped("jobs", "id,status,story_id,state").eq("article_id", articleId).maybeSingle(),
  ]);
  if (a.error || i.error || j.error || !eligible(a.data, i.data, j.data?.status)) return null;
  return { supabase, website, user, article: a.data, current: i.data, job: j.data ?? { state: {} } };
}

async function setup(input) {
  const { website, job, current, article, supabase } = input;
  const db = createAdminClient();
  const { data: settings, error } = await db.from("network_settings").select("default_ai_model").single();
  if (error) throw Error("Settings unavailable");
  if (current?.storage_path) current.hashes = (await currentImageCheck(db, article, current)).hashes;
  const context = { ...input, db, draft: article, network: settings };
  const config = resolveProvider(context);
  const snapshot = editorSnapshot(input, config.mode);
  context.assertControls = async () => {
    const latest = await load(website.id, article.id);
    if (!latest || JSON.stringify(snapshot) !== JSON.stringify(editorSnapshot(latest, config.mode)))
      throw Error("Article changed");
  };
  const generate = async (request) => {
    await context.assertControls();
    return generateForEditor(db, website.id, {
      model: textModelFor(context),
      timeoutMs: 20000,
      maxOutputTokens: 2048,
      imageRequest: context.imageRequest,
      ...request,
    });
  };
  if (job.story_id) {
    const story = await supabase
      .from("story_candidates")
      .select("title,url,image_url")
      .eq("website_id", website.id)
      .eq("id", job.story_id)
      .maybeSingle();
    context.story = story.data ?? {};
  }
  context.pages = job.state.checked_evidence ?? job.state.evidence ?? [];
  return { config, snapshot, context, generate };
}

const stale = { error: "The article, image or search changed. Reload and try again." };

export async function findAlternatives(websiteId, articleId, token = null) {
  const input = await load(websiteId, articleId);
  if (!input) return stale;
  try {
    const { config, snapshot, context, generate } = await setup(input);
    if (config.warning || !config.provider) return { error: config.warning ?? "Enable a discovery provider first." };
    const session = token ? openSelection(token, snapshot) : {};
    if (token && !session.progress) return stale;
    context.imageRequest = session.imageRequest ?? randomUUID();
    const needsSources =
      !session.progress || (config.provider.test && !session.progress.round && !session.progress.queue);
    if (!context.pages.length && !context.story?.title && needsSources) {
      const { data } = await input.supabase
        .from("article_sources")
        .select("url")
        .eq("website_id", websiteId)
        .eq("article_id", articleId)
        .limit(4);
      const net = network();
      const pages = await Promise.allSettled(
        (data ?? []).map((s) => collectEvidence(s.url, [], { ...net, images: config.provider.test, imageOnly: true })),
      );
      context.pages = pages.flatMap((p) => (p.value ? [p.value] : []));
      if (!context.pages.length) return { error: "Add a readable public article source before searching." };
    }
    const result = await discoveryStep(context, session.progress, undefined, { editor: true, config, generate });
    if (result.progress)
      return { next: seal(snapshot, { progress: result.progress, imageRequest: context.imageRequest }) };
    await recordAudit({
      action: "article.image_search",
      entityType: "article",
      entityId: articleId,
      websiteId,
      actorId: input.user.id,
      details: { mode: config.mode, count: result.choices?.length ?? 0 },
    });
    if (!result.choices) return { error: result.warnings?.[0] ?? "No match found." };
    return {
      choices: result.choices.map((item) => ({
        token: seal(snapshot, { selection: proposal(item), brief: result.brief, imageRequest: context.imageRequest }),
        previewUrl: "data:image/jpeg;base64," + item.preview,
        alt_text: item.alt,
        width: item.width,
        height: item.height,
        focal_x: item.focal_x,
        focal_y: item.focal_y,
        credit: item.candidate.credit,
        source: item.candidate.pageUrl,
        paid: config.provider.paid,
        internal_test: config.provider.test,
      })),
    };
  } catch (error) {
    return /budget/i.test(error.message)
      ? { error: "Image search paused. Check the site and network AI budgets." }
      : stale;
  }
}

export async function selectAlternative(websiteId, articleId, token) {
  const input = await load(websiteId, articleId);
  if (!input) return stale;
  try {
    const { config, snapshot, context, generate } = await setup(input);
    const choice = openSelection(token, snapshot);
    if (!choice.imageRequest) return stale;
    context.imageRequest = choice.imageRequest;
    const { image } = await commitAlternative(context, config, choice, generate);
    await recordAudit({
      action: "article.image_chosen",
      entityType: "article",
      entityId: articleId,
      websiteId,
      actorId: input.user.id,
      details: { image_id: image.id, provider: config.mode },
    });
    revalidatePath("/articles/" + articleId);
    return { ok: true };
  } catch {
    return {
      error: "Selection could not be confirmed. Reload before retrying. For a paid image, check the transaction first.",
    };
  }
}
