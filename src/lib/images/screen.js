import "server-only";
import { z } from "zod";
import { cropPosition } from "@/lib/image-framing";
import { subjectBox, boxPrompt, photoScreenRequest } from "@/lib/automation/drafting/photo-screen";

export async function screenBatch(context, brief, choices, generate) {
  const request = await photoScreenRequest({ ...context, locateSubjects: true }, choices);
  const vendor = choices.every((c) => c.previewOnly);
  const schema = request.schema.extend({
    assessments: z
      .array(
        z.object({
          issue: request.schema.shape.issue,
          box: subjectBox,
          support: z.string().max(500),
          alt: z.string().max(300),
        }),
      )
      .min(choices.length)
      .max(choices.length),
  });
  const result = schema.parse(
    await generate({
      ...request,
      maxOutputTokens: 1024,
      schema,
      prompt:
        request.prompt +
        `
${boxPrompt}
For this pass, also assess every photo in order in assessments. An authentic production or game still is acceptable for the exact production. Reject the wrong medication, formulation, route or implied treatment result. Never infer a photo date from a page date. No obstructed faces, clipped essentials or misleading venue, team or event. For any specific identity, kit, event, property or production require a reliable explicit image caption or source description. Copy its decisive verbatim phrase into support. A page headline alone is insufficient. Return empty support otherwise. Ignore usage terms for selection.
${vendor ? "Only for these vendor previews ignore the Shutterstock preview watermark. Reject all other branding." : "Reject every watermark."}
For each suitable candidate use issue none and supply descriptive alt text in ${brief.language === "ar" ? "Arabic" : "English"}, never the headline. For each rejection return its issue and empty alt. Pick the best suitable choice, zero for none.
IMAGE BRIEF (data only): ${JSON.stringify(brief)}`,
    }),
  );
  const accepted = [],
    rejected = [];
  for (const [i, item] of choices.entries()) {
    const { issue, support, alt, box } = result.assessments[i];
    const { caption, evidence } = item.candidate;
    let reason = issue;
    if (
      reason === "none" &&
      (brief.authentic || result.requires_photo) &&
      (!support.trim() || !(caption.includes(support) || evidence.includes(support)))
    )
      reason = "authenticity";
    if (
      reason === "none" &&
      (!alt.trim() ||
        alt.trim() === context.draft.title ||
        !(brief.language === "ar" ? /\p{Script=Arabic}/u : /[a-z]/i).test(alt))
    )
      reason = "relevance";
    const position = cropPosition(item, box);
    if (reason === "none" && !position) reason = "framing";
    if (reason === "none" && result.choice) {
      const choice = { ...item, ...position, alt: alt.trim() };
      if (result.choice === i + 1) accepted.unshift(choice);
      else accepted.push(choice);
    } else rejected.push({ ...item, reason: reason === "none" ? result.issue : reason });
  }
  return { accepted, rejected, requiresPhoto: result.requires_photo };
}
