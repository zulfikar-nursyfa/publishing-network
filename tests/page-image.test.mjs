import assert from "node:assert/strict";
import test from "node:test";
import { pageImage } from "../src/lib/automation/page-text.js";
import { imageCandidates, selectSourceImage } from "@/lib/automation/drafting/source-images";
import { rejectedBefore, rememberRejected } from "@/lib/automation/drafting/rejected-images";
import { imagePrompt } from "@/lib/automation/drafting/prompts";
import { pickImage } from "@/lib/automation/drafting/illustrate";
import { parseFeed } from "@/lib/automation/feed";
import sharp from "sharp";

test("pageImage reads og:image in either attribute order and resolves relative URLs", () => {
  const page = "https://example.com/news/a";
  assert.equal(
    pageImage('<meta property="og:image" content="https://cdn.example.com/a.jpg?x=1&amp;y=2">', page),
    "https://cdn.example.com/a.jpg?x=1&y=2",
  );
  assert.equal(pageImage('<meta content="/img/a.png" property="og:image">', page), "https://example.com/img/a.png");
  assert.equal(
    pageImage('<meta name="twitter:image" content="https://cdn.example.com/t.webp">', page),
    "https://cdn.example.com/t.webp",
  );
});

test("pageImage ignores missing and non-https images", () => {
  assert.equal(pageImage("<title>x</title>", "https://example.com/"), null);
  assert.equal(
    pageImage('<meta property="og:image" content="http://example.com/a.jpg">', "https://example.com/"),
    null,
  );
});

test("a full resolution feed image outranks thumbnails and video", () => {
  const [item] = parseFeed(`<rss><channel><item><title>News</title><link>https://test.example/news</link>
    <media:thumbnail url="thumb.jpg" />
    <media:content medium="video" width="1920" url="video.mp4"/>
    <media:content width="150" url="small.jpg"/>
    <media:group><media:content width="1200" url="full.jpg"/></media:group>
    </item></channel></rss>`);
  assert.equal(item.imageUrl, "full.jpg");
});

test("feed and page choices are deduplicated without mixing credits or usage terms", () => {
  const source = { id: "f", name: "Feed", attribution_note: "Feed only" };
  const story = { source_id: "f", image_url: "https://f.com/i.jpg", url: "https://f.com" };
  const pages = [
    { url: "https://a.com/1", publisher: "A", image_url: null },
    { url: "https://b.com/2", publisher: "B", image_url: "https://b.com/i.jpg" },
    { url: "https://a.com/3", publisher: "A", image_url: story.image_url },
  ];
  const choices = imageCandidates(story, [source], pages);
  assert.equal(choices.length, 2);
  assert.equal(choices[0].credit, "Feed");
  const page = choices[1];
  assert.deepEqual(
    [page.url, page.credit, page.pageUrl, page.source],
    ["https://b.com/i.jpg", "B", "https://b.com/2", null],
  );
  assert.deepEqual(imageCandidates({}, [], []), []);
});

test("known thumbnails, generic social cards and avatars are skipped before downloading", () => {
  const pages = [
    "https://a.com/og.jpg",
    "https://b.com/og.png",
    "https://secure.gravatar.com/avatar/?s=500",
    "https://a.com/photo-150x150.jpg",
    "https://a.com/photo.avif?w=140",
    "https://a.com/logo.png",
    "https://a.com/images/rss-icon.jpg",
    "https://a.com/feed-icon.png",
    "https://a.com/feature.jpg",
  ].map((image_url) => ({ image_url, url: "https://a.com/story" }));
  assert.deepEqual(
    imageCandidates({}, [], pages).map((c) => c.url),
    ["https://a.com/feature.jpg"],
  );
});

const photo = (width, height) =>
  sharp({ create: { width, height, channels: 3, background: "navy" } })
    .jpeg()
    .toBuffer();
const context = {
  website: { ai_model: "gemini-test" },
  job: { state: {} },
  draft: { title: "Technology in the classroom" },
  sources: [],
  story: {},
  article: { website_id: "w" },
};

test("the story page's full photo survives the download limit and an unmarked feed thumbnail", async () => {
  const page = "https://www.teamtalk.com/manchester-united/tresoldi";
  const original = "https://images.teamtalk.com/tresoldi.jpg";
  const feed = { id: "f", name: "TEAMtalk", active: true, url: "https://www.teamtalk.com/feed" };
  const story = {
    source_id: feed.id,
    url: page + "?utm_source=rss",
    image_url: "https://images.teamtalk.com/preview.jpg",
  };
  const others = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
    url: `https://other.test/${n}`,
    image_url: `https://other.test/${n}.jpg`,
    publisher: "Other",
  }));
  const choices = imageCandidates(
    story,
    [feed],
    [
      ...others,
      {
        url: page,
        publisher: feed.name,
        image_url: pageImage(`<meta property="og:image" content="${original}">`, page),
      },
    ],
  );
  assert.equal(choices.length, 8);
  assert.equal(choices[0].url, original);
  assert.equal(choices[1].url, story.image_url);
  const selected = await selectSourceImage(context, choices, {
    download: (url) => (url === original ? photo(1600, 900) : photo(150, 150)),
    used: async () => false,
    generate: async (_, __, ___, { previews }) => {
      assert.equal(previews.length, 1);
      return { choice: 1 };
    },
  });
  assert.deepEqual(selected.candidate, { url: original, pageUrl: page, credit: feed.name, source: feed });
});

test("check pixels, skip broken images and choose by visual relevance in a single call", async () => {
  const choices = ["small", "missing", "bus", "classroom"].map((url) => ({ url }));
  const selected = await selectSourceImage(context, choices, {
    used: async () => false,
    download: async (url) => {
      if (url === "missing") throw new Error("403");
      return url === "small" ? photo(140, 93) : photo(url === "bus" ? 1250 : 1200, 675);
    },
    generate: async (_db, _job, _worker, options) => {
      assert.equal(options.previews.length, 2);
      assert.equal(options.operation, "screen");
      assert.match(options.prompt, /Technology in the classroom/);
      assert.equal((await sharp(Buffer.from(options.previews[0], "base64")).metadata()).width, 448);
      return options.schema.parse({ choice: 2 });
    },
  });
  assert.equal(selected.candidate.url, "classroom");
  assert.equal((await sharp(selected.file.bytes).metadata()).width, 1200);
});

test("a thumbnail alone costs no screening call and a model can reject all source photos", async () => {
  const choices = [{ url: "generic" }];
  await assert.rejects(
    selectSourceImage(context, choices, { download: () => photo(150, 150), generate: assert.fail }),
    /1200×675/,
  );
  await assert.rejects(
    selectSourceImage(context, choices, {
      used: async () => false,
      download: () => photo(1200, 675),
      generate: async () => ({ choice: 0 }),
    }),
    /No source image clearly/,
  );
});

test("a missing reuse migration stops both providers before any paid call", async () => {
  const db = {
    rpc: async (name, args) => {
      assert.equal(name, "featured_image_used_elsewhere");
      assert.equal(args.target_website, "w");
      return { error: { code: "PGRST202", message: "schema cache" } };
    },
  };
  const result = await pickImage({ ...context, db });
  assert.equal(result.image, null);
  assert.match(result.warnings[0], /migration 73/);
  assert.equal(result.fallback, undefined);
});

test("a rejected photo schedules one illustration on a fresh lease without re-screening", async () => {
  const calls = [];
  const options = {
    ...context,
    db: { rpc: async () => ({ data: false }) },
    story: { url: "https://publisher.test/news", image_url: "https://publisher.test/news.jpg" },
  };
  const providers = {
    source: async () => {
      calls.push("screen");
      throw new Error("Unrelated");
    },
    generate: async () => {
      calls.push("illustrate");
      return { source_kind: "ai_generated" };
    },
  };
  const { fallback } = await pickImage(options, undefined, providers);
  assert.match(fallback, /Unrelated/);
  assert.deepEqual(calls, ["screen"]);
  const next = { ...options, job: { state: { image_fallback: fallback } } };
  const result = await pickImage(next, undefined, providers);
  assert.equal(result.pending.source_kind, "ai_generated");
  assert.deepEqual(calls, ["screen", "illustrate"]);
  assert.equal(result.fallback, undefined);
});

test("reject tall originals and used photos before ranking remaining alternatives", async () => {
  const options = [{ url: "portrait" }, { url: "reused" }, { url: "alternative" }];
  const picked = await selectSourceImage(context, options, {
    download: (url) => (url === "portrait" ? photo(1350, 2000) : photo(url === "reused" ? 1250 : 1200, 675)),
    used: async (_, __, file) => (await sharp(file.bytes).metadata()).width === 1250,
    generate: async (_, __, ___, { previews }) => {
      assert.equal(previews.length, 1);
      return { choice: 1 };
    },
  });
  assert.equal(picked.candidate.url, "alternative");
});

test("a generated illustration must pass visual screening before save, including on recheck", async () => {
  const pending = { storage_path: "w/a/photo.jpg", source_kind: "ai_generated" };
  const calls = [];
  const options = {
    ...context,
    article: { website_id: "w", id: "a" },
    job: { state: { pending_illustration: pending } },
    db: {
      rpc: async () => ({ data: false }),
      storage: {
        from: () => ({
          remove: async () => {
            calls.push("cleanup");
            return {};
          },
        }),
      },
    },
    assertControls: async () => calls.push("controls"),
  };
  const deps = {
    generate: assert.fail,
    source: assert.fail,
    download: async () => ({ bytes: await photo(1300, 725) }),
    screen: async () => null,
  };
  const rejected = await pickImage(options, assert.fail, deps);
  assert.equal(rejected.image, null);
  assert.equal(rejected.retry, true);
  const retried = await pickImage(
    { ...options, job: { state: { pending_illustration: pending, illustration_retry: true } } },
    assert.fail,
    deps,
  );
  assert.equal(retried.retry, false);
  options.job.state.image_fallback = "Source image not added: no suitable photo";
  assert.match(rejected.warnings[0], /editorial screening/);
  const passed = await pickImage(
    options,
    (image) => {
      calls.push("save");
      return image;
    },
    { ...deps, screen: async (_, photos) => photos[0] },
  );
  assert.equal(passed.image, pending);
  assert.deepEqual(passed.warnings, []);
  assert.deepEqual(calls, ["cleanup", "cleanup", "controls", "save"]);
});

test("a rejected source stays excluded across URLs and later checks, even without visual detail", async () => {
  const state = {};
  const ctx = { ...context, job: { state } };
  const choices = [{ url: "original" }];
  const first = await photo(1200, 675);
  const providers = {
    used: async () => false,
    download: async (url) => (url === "new" ? photo(1250, 675) : first),
    generate: async () => ({ choice: 0 }),
  };
  await assert.rejects(selectSourceImage(ctx, choices, providers), (error) => {
    rememberRejected(state, error.rejected);
    return error.rejected.length === 1;
  });
  assert.deepEqual(Object.keys(state.rejected_images[0]).sort(), ["hashes", "identity"]);
  const selected = await selectSourceImage(ctx, [{ url: "mirror" }, { url: "new" }], {
    ...providers,
    generate: async (_, __, ___, { previews }) => {
      assert.equal(previews.length, 1);
      return { choice: 1 };
    },
  });
  assert.equal(selected.candidate.url, "new");
});

test("a repeated illustration cannot be screened back in after rejection", async () => {
  const bytes = await photo(1200, 675);
  const state = { pending_illustration: { storage_path: "w/a/first.jpg", hashes: [] } };
  const deleted = [];
  const db = {
    rpc: async () => ({ data: false }),
    storage: {
      from: () => ({
        remove: async (paths) => {
          deleted.push(...paths);
          return {};
        },
      }),
    },
  };
  const ctx = { ...context, db, article: { website_id: "w", id: "a" }, job: { state } };
  const providers = { download: async () => ({ bytes }), screen: async () => null };
  const first = await pickImage(ctx, assert.fail, providers);
  assert.equal(first.retry, true);
  rememberRejected(state, first.rejected);
  state.illustration_retry = true;
  state.pending_illustration.storage_path = "w/a/repeated.jpg";
  const repeated = await pickImage(ctx, assert.fail, { ...providers, screen: assert.fail });
  assert.match(repeated.warnings[0], /already rejected/);
  assert.equal(repeated.retry, false);
  assert.deepEqual(deleted, ["w/a/first.jpg", "w/a/repeated.jpg"]);
});

test("a rejected photo also excludes a visually matching re-encoding and bilingual briefs differ", async () => {
  const hashes = ["a".repeat(36)];
  const state = { rejected_images: [{ identity: "file:other", hashes }] };
  assert(rejectedBefore(state, Buffer.from("different bytes"), ["b" + "a".repeat(35)]));
  assert(!rejectedBefore(state, Buffer.from("different bytes"), ["5".repeat(36)]));
  assert.notEqual(
    imagePrompt(context.draft, "general", false, "ar"),
    imagePrompt(context.draft, "general", false, "en"),
  );
});

test("a rejected legacy URL is skipped before downloading the next source", async () => {
  const ctx = {
    ...context,
    job: { state: { rejected_images: [{ identity: "url:https://cdn.test/old.jpg", hashes: [] }] } },
  };
  const downloaded = [];
  const selected = await selectSourceImage(
    ctx,
    [{ url: "https://cdn.test/old.jpg" }, { url: "https://cdn.test/new.jpg" }],
    {
      used: async () => false,
      download: async (url) => {
        downloaded.push(url);
        return photo(1250, 675);
      },
      generate: async () => ({ choice: 1 }),
    },
  );
  assert.equal(selected.candidate.url, "https://cdn.test/new.jpg");
  assert.deepEqual(downloaded, [selected.candidate.url]);
});
