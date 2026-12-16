import "server-only";
import { z } from "zod";
import { generateForEditor } from "@/lib/ai/editor";
import { nicheGuideFor, textModelFor } from "./context";
import { screenPrompt } from "./prompts";

/** Stories screened per AI call; about 3k tokens of input with the niche guide. */
export const SCREEN_BATCH = 20;

const screenSchema = z.object({
  stories: z
    .array(
      z.object({
        story: z.int().min(1).max(SCREEN_BATCH),
        fits: z.boolean(),
        duplicate: z.boolean(),
        // Opinion, commentary, column or editorial: shown as its own skip reason.
        opinion: z.boolean().default(false),
        reason: z
          .string()
          .trim()
          .overwrite((value) => value.slice(0, 300)),
      }),
    )
    .max(SCREEN_BATCH),
});

/**
 * One budgeted AI call judging whether each story fits the website's niche, from its headline and summary.
 * Returns story id → { fits, opinion, reason }; a story the AI left out is missing and is screened again next time.
 */
export async function screenStories(db, website, network, stories, coverage = []) {
  const [niche, categories] = await Promise.all([
    website.niche_id
      ? db.from("niches").select("*, network:networks(kind)").eq("id", website.niche_id).single()
      : Promise.resolve({ data: null }),
    db.from("categories").select("name, description").eq("website_id", website.id).is("archived_at", null),
  ]);
  if (niche.error || categories.error) throw new Error("Could not load the niche guide for story screening");
  const site = { ...website, niche: niche.data };
  const output = await generateForEditor(db, website.id, {
    model: textModelFor({ website, network }),
    operation: "screen",
    prompt: screenPrompt(site, nicheGuideFor(site), categories.data, stories, coverage),
    schema: screenSchema,
    maxOutputTokens: 2048,
  });
  return new Map(
    output.stories
      .filter(({ story }) => stories[story - 1])
      .map(({ story, fits, duplicate, opinion, reason }) => [
        stories[story - 1].id,
        { fits, duplicate, opinion, reason },
      ]),
  );
}
