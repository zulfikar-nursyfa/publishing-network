/**
 * Numbers in English and Arabic text as values, so a check compares 11712 with "11,712", "11 ألفًا و712",
 * "eleven thousand seven hundred and twelve" or "11.7 thousand" alike. One parser instead of a pattern for
 * each way of writing a number found in a review.
 */

const ARABIC_DIGITS = /[٠-٩۰-۹]/g;
export const CURRENCY_CODES = "AED USD SAR QAR OMR KWD BHD JOD EUR GBP CNY RMB INR Dh Dhs SR QR KD BD Rs".split(" ");
// Sources often write a code against the figure ("AED80,000"), which would otherwise read as one word.
const STUCK_CURRENCY = new RegExp(`(?<!\\p{L})(${CURRENCY_CODES.join("|")})(?=\\d)`, "gu");

/**
 * Arabic digits as Latin ones, thousands separators removed and currency codes split from figures:
 * "1,000", "١٠٠٠" and "AED1,000" all give "1000".
 */
export function latinDigits(text) {
  return (
    text
      // Both Arabic digit blocks start at a code point ending in 0, so the low four bits are the digit.
      .replace(ARABIC_DIGITS, (digit) => String(digit.charCodeAt(0) & 0xf))
      .replace(/٫/g, ".")
      .replace(/(\d)[,٬](?=\d{3}\b)/g, "$1")
      .replace(STUCK_CURRENCY, "$1 ")
  );
}

const words = (list, start, step = 1) => list.split(" ").map((word, index) => [word, start + index * step]);
const NUMBER_WORDS = new Map([
  ...words("one two three four five six seven eight nine ten", 1),
  ...words("eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen", 11),
  ...words("twenty thirty forty fifty sixty seventy eighty ninety", 20, 10),
  ...words("واحد اثنان ثلاثة أربعة خمسة ستة سبعة ثمانية تسعة عشرة", 1),
  ...words("واحدة اثنتان ثلاث أربع خمس ست سبع ثماني تسع عشر", 1),
  ["أحد", 1],
  ["إحدى", 1],
  ["اثنين", 2],
  ["اثنتين", 2],
  ["ثمان", 8],
  ...words("عشرون ثلاثون أربعون خمسون ستون سبعون ثمانون تسعون", 20, 10),
  ...words("عشرين ثلاثين أربعين خمسين ستين سبعين ثمانين تسعين", 20, 10),
  ...["مئتان", "مئتين", "مائتان", "مائتين"].map((word) => [word, 200]),
  ...["ألفان", "ألفين"].map((word) => [word, 2000]),
  // "ثلاثمئة" to "تسعمئة", either spelling.
  ...["ثلاث", "أربع", "خمس", "ست", "سبع", "ثماني", "تسع"].flatMap((unit, index) =>
    ["مئة", "مائة"].map((hundred) => [unit + hundred, (index + 3) * 100]),
  ),
]);
const HUNDREDS = new Set(["hundred", "مئة", "مائة"]);
const SCALE_WORDS = new Map([
  ...["thousand", "ألف", "آلاف"].map((word) => [word, 1e3]),
  ...["million", "mn", "مليون", "ملايين"].map((word) => [word, 1e6]),
  ...["billion", "bn", "مليار", "مليارات", "بليون"].map((word) => [word, 1e9]),
  ...["trillion", "tn", "تريليون"].map((word) => [word, 1e12]),
]);
const CONNECTORS = new Set(["and", "و", "-"]);

/** A word's role in a number: its value, a hundred, a scale, or null. Arabic "و" and case endings are dropped. */
function wordRole(token) {
  const bare = token.replace(/\p{M}/gu, "");
  for (const word of [bare, bare.replace(/ا$/u, ""), bare.replace(/^و(?=\p{L}{2})/u, "")]) {
    if (NUMBER_WORDS.has(word)) return { value: NUMBER_WORDS.get(word) };
    if (HUNDREDS.has(word)) return { hundred: true };
    if (SCALE_WORDS.has(word)) return { scale: SCALE_WORDS.get(word) };
  }
  return null;
}

// Whether v joins the number so far: "twenty" + "five", "three hundred" + "twelve", Arabic "خمسة" + "وعشرون".
const joins = (current, v) =>
  current === 0 ||
  (current >= 20 && current < 100 && current % 10 === 0 && v < 10) ||
  (current >= 100 && current < 1000 && current % 100 === 0 && v < 100) ||
  (current > 0 && current < 10 && (v === 10 || (v >= 20 && v < 100 && v % 10 === 0)));

/**
 * Every number phrase in the text: its value as a string ("11712", "2.5") and the digit figures written in it,
 * so a figure the sources give in another form ("11 ألفًا و712" for 11,712) counts as sourced.
 */
export function numberPhrases(text) {
  const prepared = latinDigits(text.normalize("NFKC").toLowerCase())
    // A lone m or b only counts written against the number ("15.6bn", "5m"), not "5 m" for metres.
    .replace(/(\d)(m|b)(?!\p{L})/gu, "$1 $2illion");
  const phrases = [];
  let total = 0;
  let current = 0;
  let lastScale = Infinity;
  let figures = [];
  let groupStart = 0;
  let digitsLast = false;
  const flush = () => {
    if (total || current) phrases.push({ value: String(Math.round((total + current) * 1e6) / 1e6), figures });
    total = current = 0;
    lastScale = Infinity;
    figures = [];
    groupStart = 0;
    digitsLast = false;
  };
  for (const token of prepared.match(/\d+(?:\.\d+)?|[\p{L}\p{M}]+|\S/gu) ?? []) {
    const digits = /^\d/.test(token);
    const role = digits ? { value: Number(token) } : CONNECTORS.has(token) ? { connector: true } : wordRole(token);
    if (!role) flush();
    else if (role.value !== undefined) {
      // Two written figures never add up ("2020 and 2025"); a figure after a scale must be smaller than it.
      if ((digits && digitsLast && current) || !joins(current, role.value) || (total && role.value >= lastScale))
        flush();
      current += role.value;
      if (digits) figures.push(token);
      digitsLast = digits;
    } else if (role.hundred) {
      if (current >= 10) flush();
      current = (current || 1) * 100;
    } else if (role.scale) {
      if (!total && !current) continue;
      if (total && role.scale >= lastScale) {
        // "2 million 3 million": the 3 starts a new amount, so close the first without it.
        const [pending, pendingFigures] = [current, figures.slice(groupStart)];
        current = 0;
        figures = figures.slice(0, groupStart);
        flush();
        [current, figures] = [pending, pendingFigures];
      }
      // Each scaled group also stands alone: "$15.6bn and 2.5 million" may be two amounts, not one.
      const group = figures.slice(groupStart);
      phrases.push({ value: String(Math.round((current || 1) * role.scale * 1e6) / 1e6), figures: group });
      groupStart = figures.length;
      total += (current || 1) * role.scale;
      current = 0;
      lastScale = role.scale;
      digitsLast = false;
    }
  }
  flush();
  // "nine in ten" (90%), "تسعة من كل عشرة".
  for (const [, count] of prepared.matchAll(/(\S+)\s+(?:in|out of|من(?: كل)?)\s+(?:ten|10|عشرة)(?!\p{L})/gu)) {
    const value = /^\d$/.test(count) ? Number(count) : wordRole(count)?.value;
    if (value > 0 && value < 10) phrases.push({ value: String(value * 10), figures: [] });
  }
  return phrases;
}
