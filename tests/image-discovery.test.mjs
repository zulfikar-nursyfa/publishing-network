import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { fixture, run, photo, plan, verdict } from "./discovery-fixture.mjs";
import { pagePhotos } from "@/lib/images/extract";
import { photoKey, publicUrl } from "@/lib/images/candidate";
import { network } from "@/lib/images/network";
import { preparePhoto } from "@/lib/images/prepare";
import { imageMode, resolveProvider } from "@/lib/images/providers";
import { cropPosition } from "@/lib/image-framing";
import { screeningProblem } from "@/lib/automation/drafting/photo-screen";
import { discoveryStep, proposal } from "@/lib/images/pipeline";
import { commitAlternative, eligible, editorSnapshot, seal, openSelection } from "@/lib/images/editor";
import { LostLease } from "@/lib/automation/drafting/errors";
import { articleImageProblem } from "@/lib/automation/approval";
import { TEST_WARNING } from "@/lib/images/release";
import { responseSchema } from "@/lib/automation/draft-checks";
import { visuallySimilar, visualHashes } from "@/lib/storage/visual-match";
import { MAX_ARTICLE_IMAGE_BYTES } from "@/lib/validation";
import { illustrateStep } from "@/lib/automation/drafting/illustrate";

test("web source discovery recovers the actual original, respects robots, never consults stock or reuse terms", async () => {
  const { context, records, files } = fixture();
  const config = resolveProvider(context, {
    FEATURED_IMAGE_MODE: "web_test",
    SHUTTERSTOCK_ENABLE_PURCHASES: "true",
    SHUTTERSTOCK_API_TOKEN: "secret-key",
  });
  const html = `<meta property="og:image" content="portrait-90x60.jpg"><meta name="twitter:image" content="/second.jpg">
    <script type="application/ld+json">{"image":{"@type":"ImageObject","contentUrl":"portrait.jpg","dateCreated":"2025-12-01","creditText":"Agency"}}</script>
    <nav><img src="/menu.jpg"></nav><figure><a href="/portrait.jpg"><picture><source srcset="/fail.jpg 2000w, /portrait.jpg 1280w"><img data-src="portrait-90x60.jpg" alt="Small"></picture></a><figcaption>David Kallery at the meeting</figcaption></figure>
    <img data-lazy-src="/gallery.jpeg"><img src="/logo.png"><img src="http://evil.test/f.jpeg"><img src="/track.png" width="1" height="1">`;
  const photos = pagePhotos(html, html, context.story.url);
  assert.equal(photos.length, 3);
  assert.equal(photos[0].caption, "David Kallery at the meeting");
  assert.equal(photos[0].date, "2025-12-01");
  assert.equal(photos[0].credit, "Agency");
  assert.equal(photoKey("https://news.test/portrait.jpg?w=90"), photoKey("https://news.test/portrait-90x60.jpg"));
  context.pages = [{ url: context.story.url, photos: [photos[0]], license: "all rights reserved" }];
  const requests = [];
  const net = network(async (url) => {
    requests.push(url.pathname);
    assert.equal(url.hostname, "news.test");
    if (url.pathname === "/robots.txt") return { status: 200, body: "User-agent: *\nDisallow: /blocked" };
    if (url.pathname === "/fail.jpg") return { status: 302 };
    return { status: 200, raw: await photo(1280, 1800) };
  });
  const result = await run(context, {
    config,
    net,
    generate: async (req) => {
      assert.ok(responseSchema(req.schema));
      if (!req.previews) return { ...plan, authentic: true };
      assert.match(req.prompt, /Agency/);
      assert.match(req.prompt, /2025-12-01/);
      assert.equal((await sharp(Buffer.from(req.previews[0], "base64")).metadata()).height, 448);
      return verdict("David Kallery at a meeting", "David Kallery");
    },
  });
  assert.deepEqual(requests, ["/robots.txt", "/fail.jpg", "/portrait.jpg"]);
  assert.equal(result.image.internal_test, true);
  assert.equal(result.image.credit, "Agency");
  assert.equal(result.image.license, null);
  assert.equal(result.image.source_url, context.story.url);
  assert.equal(files.size, 1);
  assert.equal(records[0].fields.focal_y, result.image.focal_y);
  await assert.rejects(net.download("https://news.test/blocked"), /robots/);
  for (const url of [
    "ftp://bad.test",
    "https://x:p@bad.test",
    "https://bad.test:9090",
    "https://host.test/x?X-Amz-Signature=abc",
  ])
    assert.equal(publicUrl(url), null);
});
test("grounded research changes queries after rejection, uses only real returned links, and keeps verification untouched", async () => {
  const { context, config } = fixture();
  context.website.image_search_rounds = 2;
  context.pages[0].image_url = null;
  const before = structuredClone([context.pages, context.job.state, context.draft]);
  const queries = [];
  const net = network(async (url) => {
    if (url.pathname === "/robots.txt") return { status: 404 };
    if (url.pathname.endsWith(".png"))
      return { status: 200, raw: await photo(1280, 720, url.pathname.includes("1") ? "red" : "blue") };
    const body =
      '<main><figure><img src="' + url.pathname + '.png"><figcaption>Clinical monitoring</figcaption></figure></main>';
    return { status: 200, body, headers: { "content-type": "text/html" } };
  });
  const result = await run(context, {
    config,
    net,
    generate: async (req) => {
      if (req.search) {
        queries.push(req.prompt);
        return {
          candidates: [
            {
              groundingMetadata: {
                groundingChunks: [
                  { web: { uri: "https://care.test/gallery-" + queries.length } },
                  { web: { uri: "http://bad.test" } },
                ],
              },
            },
          ],
        };
      }
      if (!req.previews) return plan;
      return queries.length === 1
        ? { choice: 0, issue: "framing", assessments: [{ issue: "framing", box: [0, 0, 0, 0], support: "", alt: "" }] }
        : verdict();
    },
  });
  assert.equal(queries.length, 2);
  assert.match(queries[1], /wide scene/);
  assert.doesNotMatch(queries.join(""), /Unpublished title|Private excerpt/);
  assert.equal(result.image.source_url, "https://care.test/gallery-2");
  assert.match(result.image.storage_path, /\.jpg$/);
  assert.deepEqual([context.pages, context.job.state, context.draft], before);
});
test("byte validation, EXIF rotation, corrupt and undersized originals, mirrored renders and compression", async () => {
  const exif = await sharp(await photo(720, 1280))
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  assert.equal((await preparePhoto(exif)).width, 1280);
  await assert.rejects(preparePhoto(exif, { maxBytes: 100 }), /optimisation/);
  for (const bytes of [
    Buffer.from("no"),
    Buffer.from([255, 216, 255, 100]),
    await photo(1199, 900),
    Buffer.alloc(8388609),
  ])
    await assert.rejects(preparePhoto(bytes));
  const width = 4743,
    height = 3162;
  let seed = 17;
  const pixels = Buffer.alloc(width * height);
  for (let i = 0; i < pixels.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pixels[i] = seed >>> 24;
  }
  const bytes = await sharp(pixels, { raw: { width, height, channels: 1 } })
    .jpeg({ quality: 50 })
    .toBuffer();
  assert.ok(bytes.length > MAX_ARTICLE_IMAGE_BYTES && bytes.length <= 8388608);
  const prepared = await preparePhoto(bytes);
  assert.equal(prepared.width, 1920);
  assert.ok(prepared.file.bytes.length <= MAX_ARTICLE_IMAGE_BYTES);
  const bands = await sharp(
    Buffer.from(
      '<svg width="1400" height="900">' +
        Array.from({ length: 18 }, (_, i) => '<rect x="' + (300 + i * 41) + '" width="24" height="900"/>').join("") +
        "</svg>",
    ),
  )
    .flatten({ background: "white" })
    .jpeg()
    .toBuffer();
  assert.ok(
    visuallySimilar(
      await visualHashes(bands),
      await visualHashes(await sharp(bands).flop().jpeg({ quality: 74 }).toBuffer()),
    ),
  );
});

test("provider contract, failure isolation, budget suspension, rejection memory and mode changes", async () => {
  const { context, config } = fixture();
  assert.equal(imageMode({}), "legacy");
  assert.equal(imageMode({ FEATURED_IMAGE_MODE: "WEB" }), "invalid");
  const generate = async (req) => (req.previews ? verdict() : plan);
  const fake = {
    name: "fake",
    paid: false,
    discover: async () => [
      { provider: "fake", id: "fake-1", pageUrl: context.story.url, variants: [{ url: "https://img.test/o.jpg" }] },
    ],
    preview: () => photo(),
    acquire: async (_c, _net, item) => item.file.bytes,
  };
  const registry = { fake: () => fake };
  const fakeConfig = resolveProvider(context, { FEATURED_IMAGE_MODE: "fake" }, registry);
  const stale = { mode: "web_test", queue: [{ id: "web" }], rejected: [{ identity: "file:old", hashes: [] }] };
  const switched = await run(context, { config: fakeConfig, generate }, undefined, stale);
  assert.equal(switched.image.provider_asset, "fake:fake-1");
  assert.equal(switched.rejected[0].identity, "file:old");
  const first = await discoveryStep(context, null, undefined, { config, generate });
  const next = await discoveryStep(context, first.progress, undefined, { config, generate });
  const value = structuredClone(next.progress);
  await assert.rejects(
    discoveryStep(context, value, undefined, {
      config,
      net: { download: () => photo() },
      generate: async () => {
        throw Error("Network AI budget would be exceeded");
      },
    }),
    /budget/,
  );
  assert.deepEqual(value, next.progress);
  assert.ok((await run(context, { config, net: { download: () => photo() }, generate }, undefined, value)).image);
  fake.discover = async () => {
    throw Error("secret-key");
  };
  const failed = await run(context, { config: fakeConfig, generate });
  assert.match(failed.warnings[0], /temporarily/);
  assert.doesNotMatch(JSON.stringify(failed), /secret-key/);
  context.assertControls = async () => {
    throw new LostLease("lost");
  };
  await assert.rejects(discoveryStep(context, null, undefined, { config, generate }), LostLease);
});

test("editor proposals are bound to user, site, article, both versions and mode, and require identical bytes", async () => {
  const { context, config, files } = fixture();
  context.user = { id: "U" };
  context.current = { id: "old", updated_at: "now" };
  const net = { download: () => photo() };
  const result = await run(context, {
    config,
    editor: true,
    net,
    generate: async (req) => {
      if (!req.previews) return plan;
      const good = verdict();
      good.assessments[0].box = [250, 800, 500, 950];
      return good;
    },
  });
  assert.equal(files.size, 0);
  const snapshot = editorSnapshot(context, config.mode),
    key = Buffer.alloc(32, 1);
  const token = seal(snapshot, { selection: proposal(result.choices[0]), brief: result.brief }, key);
  for (const field of Object.keys(snapshot))
    assert.throws(() => openSelection(token, { ...snapshot, [field]: "changed" }, key));
  const choice = openSelection(token, snapshot, key);
  await assert.rejects(
    commitAlternative(context, config, choice, assert.fail, { download: () => photo(1600) }),
    /changed/,
  );
  assert.equal(files.size, 0);
  context.supabase = {
    rpc: async (name, args) => {
      assert.equal(name, "select_image_alternative");
      assert.equal(args.expected_update, "now");
      assert.equal(args.expected_version, 3);
      return { data: "new" };
    },
  };
  const saved = await commitAlternative(context, config, choice, assert.fail, net);
  assert.equal(saved.image.id, "new");
  assert.ok(result.choices[0].focal_x >= 93);
  assert.equal(saved.image.focal_x, result.choices[0].focal_x);
  assert.ok(saved.image.internal_test);
  for (const extra of [{ status: "approved" }, { private: true }, { wp_post_id: 7 }])
    assert.ok(!eligible({ ...context.article, ...extra }));
});
test("both explicit warnings and durable test markers preserve normal review and approval", async () => {
  for (const marker of [{ internal_test: true }, { credit: TEST_WARNING }, { license: TEST_WARNING }]) {
    const {
      context: { db, article },
    } = fixture();
    db.tables.article_images.push({
      ...marker,
      role: "featured",
      article_id: article.id,
      website_id: article.website_id,
      image_identity: "file:one",
    });
    assert.equal(await articleImageProblem(db, article, { submitting: true }), null);
    assert.equal(await articleImageProblem(db, article), null);
  }
});
test("worker preserves verified text on invalid deployment configuration", async (t) => {
  const old = process.env.FEATURED_IMAGE_MODE;
  t.after(() => {
    if (old === undefined) delete process.env.FEATURED_IMAGE_MODE;
    else process.env.FEATURED_IMAGE_MODE = old;
  });
  process.env.FEATURED_IMAGE_MODE = "typo";
  const { context } = fixture();
  const state = { draft: context.draft, verification: { passed: true } };
  const warnings = await illustrateStep(context.db, { state, website_id: "site" }, "worker", {
    state,
    context,
    assertControls: assert.fail,
  });
  assert.match(warnings[0], /FEATURED_IMAGE_MODE/);
  assert.deepEqual(state.images, []);
  assert.equal(state.draft.title, "Unpublished title");
});

test("draft ticks checkpoint the public brief and both grounded rounds, or roll back without losing text", async (t) => {
  const { tickDraftJobs } = await import("@/lib/automation/jobs");
  const { automationFixture } = await import("./automation-fixture.mjs");
  const old = process.env.FEATURED_IMAGE_MODE;
  t.after(() => {
    if (old === undefined) delete process.env.FEATURED_IMAGE_MODE;
    else process.env.FEATURED_IMAGE_MODE = old;
  });
  process.env.FEATURED_IMAGE_MODE = "web_test";
  const url = "https://news.test/report",
    draft = { title: "Care report", body: "Verified text" };
  const job = {
    id: "job",
    story_id: "story",
    website_id: "site",
    status: "queued",
    step: "illustrate",
    attempt_count: 0,
    max_attempts: 1,
    state: { draft, verification: { requires_photo: true }, evidence: [{ url, text: "Public report", photos: [] }] },
  };
  const db = automationFixture({
    websites: [
      {
        id: "site",
        image_search_rounds: 2,
        ai_model: "test",
        language: "en",
        automation_mode: "review",
        monthly_ai_budget_usd: 5,
      },
    ],
    network_settings: [{ monthly_ai_budget_usd: null }],
    jobs: [job],
    categories: [],
    content_sources: [],
    story_candidates: [{ id: "story", website_id: "site", status: "selected", url, title: "Care" }],
    website_ai_spend: [{ website_id: "site", estimated_cost_usd: 0, reserved_cost_usd: 0 }],
  });
  db.rpc = async (name, { worker }) => {
    assert.equal(name, "claim_draft_job");
    Object.assign(job, {
      status: "running",
      locked_by: worker,
      locked_until: new Date(Date.now() + 120000).toISOString(),
    });
    return { data: [structuredClone(job)] };
  };
  const from = db.from,
    operations = [];
  db.from = (table) => {
    if (table !== "ai_usage") return from(table);
    const cache = {
      select: () => cache,
      eq: (key, value) => {
        if (key === "operation") operations.push(value);
        return cache;
      },
      order: () => cache,
      limit: () => cache,
      maybeSingle: async () => ({
        data: {
          result: { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(plan) }] } }] },
        },
      }),
    };
    return cache;
  };
  await tickDraftJobs(db);
  assert.equal(job.state.image_search.brief.authentic, true);
  const checkpoint = structuredClone(job.state);
  for (let round = 1; round <= 2; round++) {
    await tickDraftJobs(db);
    assert.equal(job.state.image_search.round, round);
    assert.equal(job.step, "illustrate");
  }
  await tickDraftJobs(db);
  assert.deepEqual(operations, ["screen", "search", "search"]);
  assert.equal(job.step, "create_article");
  assert.deepEqual(job.state.draft, draft);
  assert.deepEqual(job.state.images, []);
  assert.match(job.state.warnings[0], /No verified match/);
  process.env.FEATURED_IMAGE_MODE = "legacy";
  Object.assign(job, { state: checkpoint, step: "illustrate" });
  await tickDraftJobs(db);
  assert.equal(job.step, "create_article");
  assert.deepEqual(job.state.draft, draft);
  assert.match(job.state.warnings[0], /mode changed/);
  assert.equal(job.state.image_search, undefined);
});

test("failed storage verification cleans up only the new file and never attempts a swap", async () => {
  const { context, config, files } = fixture();
  files.set("current.jpg", await photo(1400));
  const store = context.db.storage.from();
  context.db.storage.from = () => ({
    ...store,
    download: async () => ({ data: new Blob(["different"]) }),
    remove: async ([path]) => {
      files.delete(path);
      return { error: null };
    },
  });
  const result = await run(
    context,
    { config, net: { download: () => photo() }, generate: async (req) => (req.previews ? verdict() : plan) },
    assert.fail,
  );
  assert.equal(result.image, null);
  assert.deepEqual([...files.keys()], ["current.jpg"]);
});

test("a concurrent attachment conflict advances to a distinct screened alternative", async () => {
  const { context, config } = fixture();
  context.pages[0].photos = [{ id: "first", variants: [{ url: "https://news.test/a.jpg" }] }];
  let saves = 0;
  const result = await run(
    context,
    {
      config,
      net: { download: (url) => photo(1280, 720, url.endsWith("/a.jpg") ? "red" : "blue") },
      generate: async (req) => {
        if (!req.previews) return plan;
        const good = verdict();
        if (req.previews.length === 2) good.assessments.push(good.assessments[0]);
        return good;
      },
    },
    async (fields) => {
      if (++saves === 1) throw Object.assign(Error("Sibling won"), { code: "PN001" });
      return fields;
    },
  );
  assert.equal(saves, 2);
  assert.ok(result.image.internal_test);
  assert.equal(result.rejected[0].asset, "web:first");
  assert.notEqual(result.image.provider_asset, "web:first");
});

test("responsive gallery URLs retain comma-separated sizes without inventing numeric page paths", () => {
  const html =
    '<picture><source srcset="photo.webp?resize=2048,1186 2048w,photo.webp?resize=1536,890 1536w"><img srcset="small.webp, thumb.webp 320w"></picture>';
  const [photo] = pagePhotos(html, html, "https://science.test/news/");
  assert.deepEqual(
    photo.variants.map((v) => [v.url, v.width]),
    [
      ["https://science.test/news/photo.webp?resize=2048,1186", 2048],
      ["https://science.test/news/photo.webp?resize=1536,890", 1536],
      ["https://science.test/news/small.webp", undefined],
      ["https://science.test/news/thumb.webp", 320],
    ],
  );
});

test("a passing model verdict cannot override clipped head bounds in any crop", async () => {
  const frame = { width: 1200, height: 800, focal_x: 0, focal_y: 50 };
  const box = [0, 480, 440, 720];
  assert.match(screeningProblem({ choice: 1, issue: "none", box }, "press", frame), /wider/);
  const adjusted = cropPosition(frame, box);
  assert.ok(adjusted.focal_x > 50);
  assert.equal(adjusted.focal_y, 0);
  assert.deepEqual(cropPosition({ ...frame, ...adjusted }, box, true), adjusted);
  for (const bad of [[0, 0, 1000, 1000], [0, 0, 0, 0], [0, 450, 700, 400], null])
    assert.equal(cropPosition(frame, bad), null);
  const { context, config, files } = fixture();
  context.website.image_search_rounds = 0;
  const result = await run(context, {
    config,
    net: { download: () => photo() },
    generate: async (req) => {
      if (!req.previews) return plan;
      const good = verdict();
      good.assessments[0].box = [100, 40, 900, 960];
      return good;
    },
  });
  assert.equal(result.image, null);
  assert.equal(files.size, 0);
});

test("an advertised large photo survives the eight-candidate limit ahead of thumbnails", () => {
  const small = Array.from({ length: 10 }, (_, i) => `<img src="/small-${i}.jpg" width="780" height="450">`).join("");
  const html = small + '<img src="/hero.jpg" width="1600" height="900">';
  const images = pagePhotos(html, html, "https://news.test/story");
  assert.equal(images.length, 8);
  assert.equal(images[0].variants[0].url, "https://news.test/hero.jpg");
});
