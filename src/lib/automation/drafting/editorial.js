import { latinDigits } from "../numbers";
import { datesIn, datedOnPublication } from "../text-checks";
import { PermanentJob } from "./errors";
import { coverageWindowDays } from "./collect";

// Only newly generated work is rewritten. Re-checks never replace a saved editor's text.
export function requestCorrection(state, verificationWarnings) {
  if (state.correction || !state.draft) return false;
  const draftProblems = (state.warnings ?? []).filter((w) =>
    /^(Shorten the headline|The draft has no category|Dates not found|Names not found|Claims of scale|Medicine or dose instructions|Health claims of certainty|Medical review claimed|AI wording|Application deadline|Upcoming event|Food safety|Blood glucose|Film release)/.test(
      w,
    ),
  );
  const findings = [...verificationWarnings.filter((w) => !w.startsWith("Registry unavailable.")), ...draftProblems];
  if (!findings.length) return false;
  state.correction = findings
    .map((w) => w.slice(0, 480))
    .join("\n")
    .slice(0, 3500);
  state.warnings = state.research_warnings ?? [];
  delete state.verification;
  delete state.sources;
  delete state.draft;
  return true;
}

export function checkAngle(angle, evidence, website, now = Date.now()) {
  if (!angle) throw new PermanentJob("The proposed article has no editorial assessment.");
  if (["off_topic", "promotional", "premature", "stale"].includes(angle.kind))
    throw new PermanentJob(`Unsuitable story (${angle.kind}): ${angle.reason}`);
  if (angle.kind === "education") return;
  const page = evidence[angle.source - 1];
  const date = angle.date;
  const event = Date.parse(date + "T00:00:00Z");
  const earliest = new Date(now);
  earliest.setUTCHours(0, 0, 0, 0);
  earliest.setUTCDate(earliest.getUTCDate() - coverageWindowDays(website));
  if (
    !page ||
    page.background ||
    page.registry_url ||
    !Number.isFinite(event) ||
    new Date(event).toISOString().slice(0, 10) !== date ||
    event < earliest.getTime() ||
    event > now ||
    !angle.quote.trim() ||
    !page.text.toLowerCase().replace(/\s+/g, " ").includes(angle.quote.toLowerCase().trim().replace(/\s+/g, " "))
  )
    throw new PermanentJob("No recent, directly supported event date. Check the original announcement or study.");
  const when = new Date(event);
  const key = when.getUTCMonth() + "-" + when.getUTCDate();
  const quote = latinDigits(angle.quote);
  if (
    !/\p{L}{3}/u.test(
      quote.replace(
        /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\b/gi,
        "",
      ),
    ) ||
    /^(?:updated|last modified|last updated|تم التحديث|آخر تحديث)\s*[:،]/iu.test(quote.trim())
  )
    throw new PermanentJob("A byline or update timestamp cannot establish a new event.");
  const years = quote.match(/\b(?:19|20)\d{2}\b/g) ?? [];
  const published = page.published_at?.slice(0, 10);
  const quotedDate =
    quote.includes(date) ||
    (datesIn(quote, false).some((d) => d.key === key) &&
      ((years.length > 0 && years.every((year) => year === date.slice(0, 4))) ||
        (!years.length && published?.startsWith(date.slice(0, 4)))));
  const sameDay =
    published === date &&
    datedOnPublication(quote, page) &&
    !/\b(?:last|next|previous|coming)\s+(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|الماضي|المقبل/iu.test(quote) &&
    !years.some((year) => year !== date.slice(0, 4));
  if (!quotedDate && !sameDay)
    throw new PermanentJob("A page date alone cannot establish a new event. Supply a dated original.");
}
