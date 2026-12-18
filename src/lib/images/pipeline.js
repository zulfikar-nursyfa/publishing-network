import "server-only";
import { generateForJob } from "@/lib/ai/usage";
import { ImageLimit } from "@/lib/ai/image-budget";
import { textModelFor } from "@/lib/automation/drafting/context";
import { isDeferred, LostLease, PermanentJob } from "@/lib/automation/drafting/errors";
import { FEATURED_IMAGE_REUSED, FEATURED_IMAGE_REUSED_MESSAGE } from "@/lib/storage/article-images";
import { imageBrief } from "./brief";
import { limits, validCandidates, assetKey } from "./candidate";
import { network } from "./network";
import { screenBatch } from "./screen";
import { fingerprint, shortlist } from "./shortlist";
import { acquirePhoto, savePhoto } from "./save";
import { resolveProvider } from "./providers";

const unavailable = "Image provider temporarily unavailable. Retry or choose an image manually.";
const reconcile = "Check the stock transaction and original before retrying. No further purchase was attempted.";
const noMatch = "No verified match. Choose a different authentic image or upload one.";
const warn = (message, rejected = []) => ({ image: null, warnings: ["Source image not added: " + message], rejected });

export function proposal({ candidate, identity, alt, focal_x, focal_y, previewOnly }) {
  return { candidate, identity, alt, focal_x, focal_y, previewOnly };
}

// Each checkpoint is safe to persist. At most one model call per phase and
// two visual batches per round. No image bytes, private paths or download links.
export async function discoveryStep(context, progress, save = (fields) => fields, options = {}) {
  const { db, article, job, worker, assertControls } = context;
  const { provider, mode, warning } = options.config ?? resolveProvider(context);
  const editor = options.editor;
  const rounds = Math.min(limits.rounds, context.website.image_search_rounds ?? 1);
  if (warning || !provider) return warn(warning || "Configure an image provider.", progress?.rejected);
  if (article.private) return warn("Private articles cannot use public image search.");
  const started = Date.now();
  const net = options.net ?? network();
  const generate =
    options.generate ??
    ((request) =>
      generateForJob(db, job, worker, { model: textModelFor(context), timeoutMs: 20000, ...request, assertControls }));
  const previous =
    progress?.mode === mode
      ? structuredClone(progress)
      : { mode, round: 0, seen: [], issues: {}, reason: "initial", rejected: [...(progress?.rejected ?? [])] };
  const { rejected } = previous;
  const prior = () => [...(job.state.rejected_images ?? []), ...rejected];
  const log = (reason, candidate) => {
    if (candidate) {
      previous.failures ??= [];
      previous.failures.push({ asset: assetKey(candidate), reason });
    }
    previous.issues[reason] = (previous.issues[reason] ?? 0) + 1;
    previous.reason = reason;
  };
  const next = () => ({ progress: previous });
  const retry = () => {
    delete previous.queue;
    if (previous.round < rounds) {
      previous.round++;
      return next();
    }
    const message = previous.issues.unavailable ? unavailable : noMatch;
    if (!editor && previous.brief.conceptual && !previous.brief.authentic)
      return { fallback: "Source image not added: " + message, rejected };
    return warn(message, rejected);
  };
  let selected;
  try {
    await assertControls();
    if (previous.round > rounds && !previous.selection)
      return warn("Search round limit lowered. Choose or upload an image.", rejected);
    if (!previous.brief) {
      const pending = await provider.outstanding?.();
      if (pending && (editor || pending.status !== "licensed" || !pending.license_id)) return warn(reconcile);
      if (pending) {
        const [candidate] = validCandidates(provider.name, [pending.candidate]);
        if (!candidate || prior().some((p) => p.asset === assetKey(candidate))) return warn(reconcile);
        previous.selection = { candidate, previewOnly: true };
      }
      previous.brief = await imageBrief(context, generate);
      return next();
    }
    const { brief, round, reason } = previous;
    if (previous.selection) {
      selected = previous.selection;
    } else if (!previous.queue) {
      const items = await provider.discover({ context, brief, round, reason, generate, net });
      const candidates = validCandidates(provider.name, items).filter((c) => !previous.seen.includes(c.id));
      if (!candidates.length) {
        log(items?.length ? "duplicate" : "empty");
        return retry();
      }
      previous.seen.push(...candidates.map((c) => c.id));
      previous.queue = candidates;
      return next();
    } else {
      const choices = await shortlist(context, provider, net, previous.queue, prior(), log);
      if (!choices.length) return retry();
      const result = await screenBatch(context, brief, choices, generate);
      brief.authentic ||= result.requiresPhoto;
      for (const item of result.rejected) {
        log(item.reason, item.candidate);
        rejected.push(fingerprint(item));
      }
      if (!result.accepted.length) return previous.queue.length ? next() : retry();
      if (editor) return { choices: result.accepted, brief, rejected };
      selected = result.accepted[0];
      previous.alternates = result.accepted.slice(1).map((item) => item.candidate);
      if (provider.paid) {
        previous.selection = proposal(selected);
        return next();
      }
    }
    const item = await acquirePhoto(context, provider, net, selected, brief, generate);
    return { ...(await savePhoto(context, provider, item, prior(), save)), rejected };
  } catch (error) {
    if (error instanceof ImageLimit && !(selected && provider.paid))
      return warn(error.message + " Choose or upload an image.", rejected);
    if (
      error instanceof LostLease ||
      error instanceof PermanentJob ||
      isDeferred(error) ||
      /Draft lease lost/.test(error.message)
    )
      throw error;
    if (selected && provider.paid && !error.conflict) return warn(reconcile, rejected);
    if (
      error.code === FEATURED_IMAGE_REUSED ||
      error.conflict ||
      error.message === "duplicate" ||
      error.message === FEATURED_IMAGE_REUSED_MESSAGE
    ) {
      if (selected) rejected.push(fingerprint(selected));
      delete previous.selection;
      log("duplicate");
      if (previous.alternates?.length) {
        previous.queue = [...previous.alternates, ...(previous.queue ?? [])];
        delete previous.alternates;
      }
      return previous.queue?.length ? next() : retry();
    }
    log("unavailable");
    if (!selected && previous.brief && !previous.queue) return retry();
    return warn(unavailable, rejected);
  } finally {
    console.info("Featured image discovery", {
      failures: previous.failures?.slice(-limits.candidates),
      mode,
      round: previous.round,
      issues: previous.issues,
      seen: previous.seen.length,
      ms: Date.now() - started,
    });
  }
}
