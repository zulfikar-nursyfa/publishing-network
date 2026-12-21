import { z } from "zod";
import { outletCount } from "./publishers";
import { latinDigits } from "./numbers";
import { datedOnPublication, datesIn, publishedKey, textWarnings, words } from "./text-checks";

const sourceUrls = z.array(z.url()).min(1).max(4);
// Gemini does not enforce string lengths, so over-long notes are cut rather than failing the job.
const clipped = (max, min = 0) =>
  z
    .string()
    .min(min)
    .overwrite((value) => value.slice(0, max));
export class DraftCheckError extends Error {}
export class CopiedPassageError extends DraftCheckError {
  constructor(passages) {
    const wording = passages.map((passage) => passage.slice(0, 200));
    super(`Draft contains a long copied passage ("${wording.join('"; "')}"); revise the sourcing and retry`);
    // One entry per redraft in the job state, so every passage of this draft goes in one string.
    this.phrase = wording.join(" … ");
  }
}
export class ShortDraftError extends DraftCheckError {
  constructor(count) {
    super("Draft is too short for editorial review");
    this.words = count;
  }
}
export const researchSchema = z.object({
  angle: clipped(800, 20),
  claims: z
    .array(
      z.object({
        claim: clipped(700, 10),
        source_urls: sourceUrls,
        evidence: z
          .array(z.object({ url: z.url(), quote: clipped(500, 15) }))
          .min(1)
          .max(4),
      }),
    )
    .min(3)
    .max(15),
  // The collected page that is the original company/government/regulator announcement, if any.
  primary_source_url: z.url().nullable(),
  sensitive: z.boolean(),
  needs_corroboration: z.boolean(),
  // Facts the pages do not confirm. The draft leaves them out and the job page shows them to the reviewer.
  unresolved: z.array(clipped(500)).max(10),
});
export const draftSchema = z.object({
  title: z.string().trim().min(15).max(200),
  // Made URL-safe in checkDraft: an Arabic or capitalised slug must not fail the draft.
  slug: z.string().trim().default(""),
  excerpt: z.string().trim().min(50).max(500),
  // No minimum here: checkDraft counts words, so a short draft is rewritten once instead of failing validation.
  body: z.string().trim().max(25000),
  category_id: z.uuid().nullable(),
  sensitive: z.boolean(),
  source_urls: sourceUrls,
  // Lengths are trimmed in checkDraft rather than rejected, so a long SEO title never fails a draft.
  seo_title: z.string().trim().default(""),
  meta_description: z.string().trim().default(""),
  focus_keyword: z.string().trim().default(""),
  tags: z.array(z.string().trim()).default([]),
});
export const seoSchema = draftSchema.pick({ seo_title: true, meta_description: true, focus_keyword: true, tags: true });

/** AI search engine fields cut to the article columns' limits. */
export function seoColumns(seo) {
  return {
    seo_title: seo.seo_title.slice(0, 70),
    meta_description: seo.meta_description.slice(0, 170),
    focus_keyword: seo.focus_keyword.slice(0, 80),
    tags: [...new Set(seo.tags.map((tag) => tag.slice(0, 50)).filter(Boolean))].slice(0, 6),
  };
}
export const verificationSchema = z.object({
  requires_photo: z.boolean().default(false),
  passed: z.boolean(),
  sensitive: z.boolean(),
  website_mismatch: clipped(300).default(""),
  issues: z.array(clipped(600)).max(20),
  checked_claims: z
    .array(
      z.object({
        // The number of the draft sentence this checks (see draftSentences); 0 in older results.
        sentence: z.number().int().min(0).max(200).default(0),
        claim: clipped(700),
        supported: z.boolean(),
        // The source sentences the claim rests on, joined by " | ", so code can confirm the support exists.
        source_quote: clipped(1000).default(""),
        // Why a sentence is unsupported, shown to the reviewer.
        note: clipped(300).default(""),
      }),
    )
    .min(3)
    .max(80),
});

const TITLE_CONNECTORS = new Set("of the and bin bint al el for at to from by on in".split(" "));

/**
 * Keep source casing for official titles; ordinary prose still counts as overlap. A 12-word run may
 * hold two ordinary words ("on behalf of His Highness…") because protocol titles alone fill it.
 */
function sourceShingles(tokens, length) {
  const phrases = [];
  const allowedProse = Math.floor(length / 6);
  for (let index = 0; index <= tokens.length - length; index++) {
    const run = tokens.slice(index, index + length);
    const prose = run.filter((word) => !/^\p{Lu}|\p{N}/u.test(word) && !TITLE_CONNECTORS.has(word.toLowerCase()));
    if (prose.length <= allowedProse) continue;
    // Count a lower-case job title following a long proper name as part of the attribution.
    if (
      length === 12 &&
      run.filter((t) => /^\p{Lu}/u.test(t)).length >= 4 &&
      /\b(?:vice president|director|head|chief executive) of\b/i.test(run.join(" ")) &&
      prose.every((t) =>
        /^(?:de|del|van|von|vice|president|director|head|chief|executive|data|analytics|technology|operations|marketing|communications|finance)$/i.test(
          t,
        ),
      )
    )
      continue;
    phrases.push([words(run.join(" ")).join(" "), index]);
  }
  return phrases;
}
const sourceTokens = (text) => text.normalize("NFKC").match(/[\p{L}\p{N}]+/gu) ?? [];

function warnOrBlock(warnings, strictChecks) {
  return (key, message) => {
    if (strictChecks.includes(key)) throw new DraftCheckError(message);
    warnings.push(message);
  };
}

/** Official pages the research relies on: configured newsroom/government sources or the one research identified. */
function primaryUrls(research, evidence) {
  const cited = new Set(research.claims.flatMap((claim) => claim.source_urls));
  return new Set(
    evidence
      .filter(
        (page) =>
          cited.has(page.url) && !page.registry_url && (page.primary || page.url === research.primary_source_url),
      )
      .map((page) => page.url),
  );
}

/**
 * Plan §8: a story needs an official source or two independent outlets. Sensitive or
 * consequential stories always need two independent sites, even with an official source.
 */
export function corroboration(research, evidence) {
  const cited = new Set(research.claims.flatMap((claim) => claim.source_urls));
  const outlets = outletCount(evidence.filter((page) => cited.has(page.url)));
  const official = primaryUrls(research, evidence).size > 0;
  const required = research.sensitive || research.needs_corroboration;
  return { required, official, outlets, met: outlets >= 2 || (official && !required) };
}

// Loose match: same words in order ignoring punctuation, or most of the quote's words on the page.
function quoteFound(quote, text) {
  const quoteWords = words(quote);
  const pageWords = words(text);
  if (!quoteWords.length) return false;
  if (` ${pageWords.join(" ")} `.includes(` ${quoteWords.join(" ")} `)) return true;
  const onPage = new Set(pageWords);
  return quoteWords.filter((word) => onPage.has(word)).length / quoteWords.length >= 0.8;
}

/** Empty strict checks preserve reviewer warnings. Core originality and validity checks always block. */
export function checkResearch(research, evidence, strictChecks = [], { verifyEachSource = false } = {}) {
  const byUrl = new Map(evidence.map((page) => [page.url, page]));
  const warnings = [];
  const warn = warnOrBlock(warnings, strictChecks);
  const claims = research.claims
    .map((claim) => {
      const evidence = claim.evidence.filter(
        (ref) =>
          claim.source_urls.includes(ref.url) && byUrl.has(ref.url) && quoteFound(ref.quote, byUrl.get(ref.url).text),
      );
      const source_urls = claim.source_urls.filter(
        (url) => byUrl.has(url) && (!verifyEachSource || evidence.some((ref) => ref.url === url)),
      );
      return { ...claim, source_urls, evidence };
    })
    .filter((claim) => claim.evidence.length && claim.source_urls.length);
  if (!claims.length) throw new DraftCheckError("None of the researched facts could be matched to the collected pages");
  if (claims.length < research.claims.length)
    warn(
      "research_quotes_missing",
      `${research.claims.length - claims.length} researched facts were dropped because their quotes were not found on the pages`,
    );
  const checked = {
    ...research,
    claims,
    primary_source_url: byUrl.has(research.primary_source_url) ? research.primary_source_url : null,
  };
  checked.corroboration = corroboration(checked, evidence);
  if (!checked.corroboration.met)
    warn(
      checked.corroboration.required ? "sensitive_second_source" : "single_unofficial_source",
      checked.corroboration.required
        ? "Sensitive or consequential story without a second independent source"
        : "No official source and only one outlet supports the story",
    );
  if (research.unresolved.length)
    warn("unresolved_claims", `Not confirmed by the sources (left out): ${research.unresolved.join("; ")}`);
  return { research: checked, warnings };
}

/** Lowercase ASCII words joined by hyphens; accents dropped, other scripts removed. */
const slugify = (value) =>
  value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 100)
    .replace(/^-+|-+$/g, "");

const shingles = (tokens, length) =>
  new Set(
    tokens
      .slice(0, Math.max(0, tokens.length - length + 1))
      .map((_, index) => tokens.slice(index, index + length).join(" ")),
  );
const draftWords = (draft) => words(`${draft.title} ${draft.excerpt ?? ""} ${draft.body}`);

/** Every source passage of 12 or more words the draft repeats, in the source's wording; overlapping runs merge. */
export function copiedPassages(draft, evidence) {
  const phrases = shingles(draftWords(draft), 12);
  const passages = new Set();
  for (const page of evidence) {
    const tokens = sourceTokens(page.text);
    let run = null;
    for (const [phrase, index] of sourceShingles(tokens, 12)) {
      if (!phrases.has(phrase)) continue;
      if (run && index <= run[1]) run[1] = index + 12;
      else {
        if (run) passages.add(tokens.slice(...run).join(" "));
        run = [index, index + 12];
      }
    }
    if (run) passages.add(tokens.slice(...run).join(" "));
  }
  return [...passages];
}

export const COPIED_WARNING = "The draft still repeats source wording";
export const copiedWarning = (passages) =>
  `${COPIED_WARNING} (${passages.map((passage) => `"${passage.slice(0, 200)}"`).join("; ")}); reword it`;

/** `copiedAllowed`: after the automatic rewrites, a copied passage becomes a reviewer warning instead of failing the job. */
export function checkDraft(
  draft,
  research,
  evidence,
  categories,
  language,
  strictChecks = [],
  copiedAllowed = false,
  kind = "general",
) {
  if (/<\/?[A-Za-z][^>]*>|https?:\/\/|javascript:/i.test(draft.body))
    throw new DraftCheckError("Draft body must be plain text; sources are attached separately");
  // Remove only a standalone first line that reproduces a known headline.
  const [lead, ...rest] = draft.body.trim().split(/\n+/);
  const headline = words(lead).join(" ");
  if (
    rest.length &&
    headline &&
    [draft.title, ...evidence.map((page) => page.title)].some((title) => title && words(title).join(" ") === headline)
  )
    draft = { ...draft, body: draft.body.trim().slice(lead.length).trimStart() };
  const count = words(draft.body).length;
  if (count < (language === "ar" ? 130 : 180)) throw new ShortDraftError(count);
  const letters = draft.body.match(/\p{L}/gu) ?? [];
  const arabic = draft.body.match(/\p{Script=Arabic}/gu) ?? [];
  if (
    !letters.length ||
    (language === "ar" ? arabic.length / letters.length < 0.5 : arabic.length / letters.length > 0.2)
  )
    throw new DraftCheckError("Draft language does not match the website");
  const copied = copiedPassages(draft, evidence);
  if (copied.length && !copiedAllowed) throw new CopiedPassageError(copied);
  const shortPhrases = shingles(draftWords(draft), 5);
  const sourcePhrases = new Set(
    evidence.flatMap((page) => sourceShingles(sourceTokens(page.text), 5).map(([phrase]) => phrase)),
  );
  if ([...shortPhrases].filter((phrase) => sourcePhrases.has(phrase)).length / Math.max(1, shortPhrases.size) > 0.35)
    throw new DraftCheckError("Draft is too similar to the collected source text");

  const warnings = copied.length ? [copiedWarning(copied)] : [];
  if (draft.title.length > 115 || words(draft.title).length > 18)
    warnings.push("Shorten the headline while retaining the study population and scope");
  const warn = warnOrBlock(warnings, strictChecks);
  const collected = new Set(evidence.map((page) => page.url));
  const researched = [...new Set(research.claims.flatMap((claim) => claim.source_urls))];
  let sourceUrls = draft.source_urls.filter((url) => collected.has(url));
  if (sourceUrls.length < draft.source_urls.length)
    warn("uncollected_citations", "The draft cited pages that were not collected; they were removed");
  if (!sourceUrls.length) sourceUrls = researched.slice(0, 4);
  const primary = primaryUrls(research, evidence);
  if (kind === "health") {
    // Preserve supporting citations when the writer omits one. Only use pages backed by checked research.
    const candidates = [
      ...new Set([...primary, ...sourceUrls.filter((url) => researched.includes(url)), ...researched]),
    ];
    const publishers = (urls) => outletCount(evidence.filter((page) => urls.includes(page.url)));
    const second = candidates.find((url) => publishers([candidates[0], url]) >= 2);
    if (!second) throw new DraftCheckError("Health drafts need a second independent source");
    sourceUrls = [...new Set([candidates[0], second, ...candidates])].slice(0, 4);
  }
  if (primary.size && !sourceUrls.some((url) => primary.has(url)))
    warn("official_source_not_cited", "The draft does not cite the official source");
  if (research.claims.some((claim) => !claim.source_urls.some((url) => sourceUrls.includes(url))))
    warn("research_not_cited", "Some researched facts are not covered by the draft's cited sources");
  const categoryId = categories.some((category) => category.id === draft.category_id) ? draft.category_id : null;
  if (!categoryId) warn("no_category", "The draft has no category; choose one before publishing");
  warnings.push(...textWarnings(draft, evidence, { language, kind }));
  return {
    draft: {
      ...draft,
      slug: slugify(draft.slug) || slugify(draft.focus_keyword) || null,
      source_urls: sourceUrls,
      category_id: categoryId,
      sensitive: draft.sensitive || research.sensitive || research.needs_corroboration,
      ...seoColumns(draft),
    },
    warnings,
  };
}

// Not after an abbreviation ("Dr. Herrmann") or before a lowercase word ("U.S. officials").
const SENTENCE_END =
  /(?<!\b(?:Dr|Prof|Assoc|Mr|Mrs|Ms|St|No|Co|Inc|Ltd|Jr|Sr|vs|e\.g|i\.e|Ph\.D|[A-Z])\.)(?<!(?<!\p{L})[دأ]\.)(?<!\b(?:\p{Lu}\.){2,})(?<!\b\p{Lu}\p{Ll}+ \p{Lu}\.)(?<=[.!?؟])\s+(?!\p{Ll})/u;

export const FIELD_LABELS = {
  title: "headline",
  excerpt: "excerpt",
  seo_title: "SEO title",
  meta_description: "meta description",
  body: "body",
};

const openQuote = (text) =>
  (text.match(/"/g)?.length ?? 0) % 2 === 1 || (text.match(/[“«]/g)?.length ?? 0) > (text.match(/[”»]/g)?.length ?? 0);

/** A line's sentences; full stops inside a quotation ("Salaries. Housing. Prices.") do not end one. */
function lineSentences(line) {
  const sentences = [];
  for (const part of line.split(SENTENCE_END)) {
    if (sentences.length && openQuote(sentences.at(-1))) sentences[sentences.length - 1] += ` ${part}`;
    else sentences.push(part);
  }
  return sentences;
}

/** Every sentence a reader sees, in order: headline, excerpt, SEO fields, then each body sentence. */
export function draftSentences(draft) {
  return Object.keys(FIELD_LABELS).flatMap((field) =>
    (draft[field] ?? "")
      .split(/\n+/)
      .flatMap(lineSentences)
      .map((text) => text.trim())
      .filter((text) => /\p{L}{2}/u.test(text))
      .map((text) => ({ field, text })),
  );
}

/** The verifier's "sentence 5" as the field and wording a reviewer can find: 'the meta description "…"'. */
function sentenceNames(text, sentences) {
  if (!sentences) return text;
  return text.replace(/\bsentences?\s+(\d+(?:\s*(?:,|&|and)\s*\d+)*)/gi, (match, numbers) =>
    numbers
      .match(/\d+/g)
      .map((number) => {
        const sentence = sentences[Number(number) - 1];
        if (!sentence) return `sentence ${number}`;
        const wording = sentence.text.length > 100 ? `${sentence.text.slice(0, 100)}…` : sentence.text;
        return `${sentence.field ? `the ${FIELD_LABELS[sentence.field]} ` : ""}"${wording}"`;
      })
      .join(" and "),
  );
}

/**
 * Verifier results as warnings. With the evidence, a claim marked supported whose quote is on no page
 * counts as unsupported: the verifier has to show its support, not only assert it. With the draft's
 * sentences, each one needs its own verdict and is reported in the draft's words, never the verifier's.
 */
const quoteWords = (text) => words(text).join(" ");

function quoteParts(claim, evidence = []) {
  const quote = claim.source_quote?.trim();
  if (!quote) return [];
  // A title can contain the separator used between evidence excerpts ("Article title | Publisher").
  const parts = quote
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.reduce((joined, part) => {
    const pair = `${joined.at(-1) ?? ""} ${part}`;
    if (joined.length && evidence.some(({ title }) => title && quoteWords(title) === quoteWords(pair)))
      joined[joined.length - 1] = pair;
    else joined.push(part);
    return joined;
  }, []);
}

const titleMatches = (quote, title) => Boolean(title && quoteWords(quote) === quoteWords(title));
const bodyMatchesExactly = (quote, text) => ` ${quoteWords(text)} `.includes(` ${quoteWords(quote)} `);

const conditionalTitle = /\b(?:plans?|planned|proposed|expected|could|might|in the works|reportedly)\b/iu;
const keepsUncertainty =
  /\b(?:plans?|planned|proposed|expected|could|might|report(?:s|ed|edly)?)\b|بحسب|وفق|تقارير|تخطط|تعتزم|من المتوقع|قد\s|مقترح/iu;

function matchingQuotePages(part, evidence) {
  const body = evidence.filter((page) => quoteFound(part, page.text));
  const titles = evidence.filter((page) => titleMatches(part, page.title));
  return { body, titles };
}

const publicationCues = [
  /\b(?:published|posted|press release issued)\s+(?:by\s+([^.;]{1,80}?)\s+)?on\s+$|\b(?:reporting|coverage) by ([^.;]{1,80}?)\s+on\s+$/iu,
  /(?<!\p{L})(?:نشر(?:ت)?(?:ه|ها)?|أورد(?:ه|ها)?)(?:\s+([^؛.]{1,80}?))?\s+(?:في|بتاريخ)\s+$/u,
  /(?<!\p{L})(?:بيان|تقرير)\s+صدر\s+(?:في|بتاريخ)\s+$/u,
  /(?<!\p{L})تقرير\s+أعد(?:ه|ته)\s+[^؛.]{1,80}?\s+في\s+موقع\s+([^؛.]{1,80}?)\s+(?:في|بتاريخ)\s+$/u,
];

/** A draft can cite an item's publication date when it explicitly dates the reporting. */
function citesPublicationDate(text, wording, key, page) {
  if (publishedKey(page) !== key) return false;
  const date = wording.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const match of text.matchAll(new RegExp(`(?<!\\d)${date}(?!\\d)`, "giu"))) {
    const before = text.slice(0, match.index).replace(/\p{M}/gu, "");
    const year = text.slice(match.index + match[0].length).match(/^,?\s+(\d{4})\b/)?.[1];
    if (year && year !== String(new Date(page.published_at).getUTCFullYear())) continue;
    const cue = publicationCues.map((pattern) => before.match(pattern)).find(Boolean);
    if (!cue) continue;
    const publisher = quoteWords(page.publisher ?? "");
    const attribution = cue.slice(1).find(Boolean);
    if (!attribution || (publisher && ` ${quoteWords(attribution)} `.includes(` ${publisher} `))) return true;
  }
  return false;
}

/**
 * Pages holding the quoted support of a supported sentence. The draft lists at most four pages it drew on,
 * so a fact from a fifth went uncited and Re-check, which reads only cited pages, failed it (PM review 25 Nov).
 */
export function quotedPages(verification, evidence) {
  const parts = verification.checked_claims
    .filter((claim) => claim.supported)
    .flatMap((claim) => quoteParts(claim, evidence));
  return evidence
    .filter((page) => parts.some((part) => quoteFound(part, page.text) || titleMatches(part, page.title)))
    .map((page) => page.url);
}

/** Worded the same whatever the verifier found; its findings are the Verification and Unsupported claim warnings. */
export const VERIFICATION_FAILED = "AI verification did not pass";

// Summaries sometimes identify the exact same multi-word name or phrase in
// another language. Require a distinctive phrase, never just a shared number.
function repeatsFinding(issue, claims) {
  const quotes = [...issue.matchAll(/['"«“]([^'"»”]{12,})['"»”]/gu)].map((m) => quoteWords(m[1]));
  return claims.some((c) => {
    if (c.supported || !c.note) return false;
    const note = quoteWords(c.note);
    if (quotes.some((q) => q.split(" ").length >= 3 && note.includes(q))) return true;
    const specific = new Set(words(issue).filter((w) => w.length >= 5));
    return (
      specific.size >= 8 &&
      [...specific].filter((w) => note.split(" ").includes(w)).length >= Math.max(7, specific.size * 0.65)
    );
  });
}

export function checkVerification(verification, strictChecks = [], evidence, sentences) {
  // A date a quoted source sentence states covers the claim, even when another source gives its figure
  // (PM review 19 Nov). A page's publication date dates only its own part: a roundup must not give
  // several announcements one source's date (PM review 14 Nov), and only when the quoted sentence ties
  // its event to that day, as with "today" (PM review 30 Nov: a price cut dated by the article's byline).
  const undated = (quotes, text) => {
    const dateText = latinDigits(text).replace(
      /\b\d{1,2}(?:st|nd|rd|th) of \p{L}+ City Development Authority\b/giu,
      "",
    );
    const dates = datesIn(dateText, false);
    if (!evidence || !dates.length) return false;
    const stated = new Set(quotes.flatMap(({ part }) => datesIn(part, true).map(({ key }) => key)));
    return dates.some(
      ({ key, wording }) =>
        !stated.has(key) &&
        !quotes.some(({ part, body, titles }) =>
          [...body, ...titles].some(
            (page) =>
              (titleMatches(part, page.title) || bodyMatchesExactly(part, page.text)) &&
              citesPublicationDate(dateText, wording, key, page),
          ),
        ) &&
        quotes.some(
          ({ part, body, titles }) =>
            ![...body, ...titles].some((page) => publishedKey(page) === key && datedOnPublication(part, page)),
        ),
    );
  };
  const warnings = [];
  const warn = warnOrBlock(warnings, strictChecks);
  if (!verification.passed) warn("verification_failed", VERIFICATION_FAILED);
  if (verification.website_mismatch?.trim())
    warnings.push(`Verification: Check the website assignment. ${verification.website_mismatch.trim()}`);
  // A verifier may summarise its own sentence notes in issues. Only absorb references
  // whose individual findings are present. Strict checks still see the raw issues.
  const explained = new Map(
    verification.checked_claims.filter((c) => !c.supported && c.note?.trim()).map((c) => [c.sentence, c.note]),
  );
  for (const issue of verification.issues) {
    const refs = [
      ...latinDigits(issue).matchAll(/\bsentences?\s+(\d+(?:\s*(?:,\s*(?:and\s+)?|&|and)\s*\d+)*)/gi),
    ].flatMap((m) => m[1].match(/\d+/g).map(Number));
    if (
      !strictChecks.includes("verification_issues") &&
      sentences &&
      !/\b(?:also|additionally|separately)\b/i.test(issue) &&
      (refs.length
        ? refs.every((n) => sentences[n - 1] && explained.has(n)) &&
          (refs.length > 1 || words(issue).some((w) => w.length >= 5 && words(explained.get(refs[0])).includes(w)))
        : repeatsFinding(
            issue,
            verification.checked_claims.filter((c) => sentences[c.sentence - 1]),
          ))
    )
      continue;
    warn("verification_issues", `Verification: ${sentenceNames(issue, sentences)}`);
  }
  const checks = sentences
    ? sentences.map(({ field, text }, index) => ({
        text: field ? `[${FIELD_LABELS[field]}] ${text}` : text,
        claim: verification.checked_claims.find((claim) => claim.sentence === index + 1),
      }))
    : verification.checked_claims.map((claim) => ({ text: claim.claim, claim }));
  for (const { text, claim } of checks) {
    const note = claim?.note ? ` (${sentenceNames(claim.note, sentences)})` : "";
    if (!claim) warn("unsupported_claims", `Not checked by AI verification: ${text}`);
    else if (!claim.supported) warn("unsupported_claims", `Unsupported claim: ${text}${note}`);
    else if (evidence) {
      const quotes = quoteParts(claim, evidence).map((part) => ({ part, ...matchingQuotePages(part, evidence) }));
      if (!quotes.length || quotes.some(({ body, titles }) => !body.length && !titles.length))
        warn("unsupported_claims", `Unsupported claim: ${text} (its quoted support is not on the source pages)`);
      else if (
        quotes.some(({ part, body }) => !body.length && conditionalTitle.test(part)) &&
        !keepsUncertainty.test(text)
      )
        warn(
          "unsupported_claims",
          `Unsupported claim: ${text} (a quoted source title describes a plan or possibility without confirming it)`,
        );
      else if (undated(quotes, text))
        warn(
          "unsupported_claims",
          `Unsupported claim: ${text} (the source it rests on does not give this date for it)`,
        );
    }
  }
  return distinctWarnings(warnings);
}

/** Run after strict checks. Preserve different problems and the original text used for feedback. */
export function distinctWarnings(warnings) {
  const details = warnings.filter(
    (w) =>
      w.startsWith("Verification: ") ||
      w.startsWith("Unsupported claim: ") ||
      w.startsWith("Not checked by AI verification: "),
  );
  const unsupported = details.filter((w) => w.startsWith("Unsupported claim: "));
  return [
    ...new Set(
      warnings.filter((w) => {
        if (w === VERIFICATION_FAILED) return !details.length;
        if (!w.startsWith("Verification: ")) return true;
        const issue = w.slice("Verification: ".length).trim();
        return !unsupported.some(
          (detail) => detail.endsWith("(" + issue + ")") || detail === "Unsupported claim: " + issue,
        );
      }),
    ),
  ];
}

/** Google's response schema uses a subset; all tighter constraints are also checked by Zod. */
export function responseSchema(schema) {
  const allowed = new Set([
    "type",
    "format",
    "enum",
    "items",
    "minItems",
    "maxItems",
    "anyOf",
    "properties",
    "required",
    "additionalProperties",
    "minimum",
    "maximum",
  ]);
  const clean = (value, properties = false) => {
    if (Array.isArray(value)) return value.map((item) => clean(item));
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value)
        // Gemini rejects the whole request for maxItems above 30 (tested November 2026).
        .filter(([key, item]) => properties || (allowed.has(key) && !(key === "maxItems" && item > 30)))
        .map(([key, item]) => [key, clean(item, key === "properties")]),
    );
  };
  return clean(z.toJSONSchema(schema));
}
