import assert from "node:assert/strict";
import sharp from "sharp";
import { automationFixture } from "./automation-fixture.mjs";
import { discoveryStep } from "@/lib/images/pipeline";
import { resolveProvider } from "@/lib/images/providers";

export const photo = (width = 1280, height = 720, background = "navy") =>
  sharp({ create: { width, height, channels: 3, background } })
    .jpeg()
    .toBuffer();
export const plan = {
  subject: "Care",
  aliases: "رعاية",
  teamAndKit: "",
  event: "",
  venue: "",
  dateRange: "",
  visible: "care visit",
  exclude: "ads",
  authentic: false,
  conceptual: false,
  searches: ["clinic", "care visit"],
};
export const verdict = (alt = "A nurse monitoring a patient", support = "") => ({
  choice: 1,
  issue: "none",
  requires_photo: false,
  assessments: [{ issue: "none", alt, support, box: [350, 400, 650, 600] }],
});

export function fixture() {
  const db = automationFixture({
    article_images: [],
    featured_image_index: [],
    featured_image_candidates: [],
    image_acquisitions: [],
  });
  const from = db.from,
    files = new Map(),
    records = [];
  db.from = (table) =>
    table !== "image_provenance"
      ? from(table)
      : {
          insert(row) {
            records.push(row);
            return { select: () => ({ single: async () => ({ data: row }) }) };
          },
        };
  db.rpc = async (name, args) => {
    if (name === "used_image_urls")
      return { data: args.candidates.filter((url) => db.tables.article_images.some((i) => i.url === url)) };
    assert.equal(name, "featured_image_used_elsewhere");
    return { data: false };
  };
  db.storage = {
    from: () => ({
      upload: async (path, bytes) => {
        files.set(path, bytes);
        return { error: null };
      },
      download: async (path) => ({ data: new Blob([files.get(path)]) }),
    }),
  };
  const article = { id: "article", website_id: "site", version: 3, status: "in_review" };
  const context = {
    db,
    article,
    website: { ai_model: "mock", language: "en" },
    story: { title: "Care", url: "https://news.test/story" },
    pages: [
      {
        url: "https://news.test/story",
        photos: [],
        image_url: "https://news.test/pic.jpg",
        publisher: "News",
        text: "Clinical follow-up",
      },
    ],
    draft: { title: "Unpublished title", excerpt: "Private excerpt" },
    sources: [],
    job: { state: { verification: { requires_photo: false } } },
    assertControls: async () => {},
  };
  const config = resolveProvider(context, { FEATURED_IMAGE_MODE: "web_test" });
  return { context, config, files, records };
}

export async function run(context, options, save, progress) {
  for (let n = 0; n < 14; n++) {
    const result = await discoveryStep(context, progress, save, options);
    if (!result.progress) return result;
    const state = JSON.stringify(result.progress);
    assert.doesNotMatch(
      state,
      /Unpublished title|Private excerpt|data:image|signed-download|secret-key|"type":"Buffer"/,
    );
    progress = JSON.parse(state);
  }
  assert.fail("Search did not terminate");
}
