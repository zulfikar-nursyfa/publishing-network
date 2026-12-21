import test from "node:test";
import assert from "node:assert/strict";
import { IMAGE_SEARCH_MODEL, imageSearchUnits, ImageLimit, reserveImageCall } from "@/lib/ai/image-budget";
import { discoveryStep } from "@/lib/images/pipeline";
import { generateForJob } from "@/lib/ai/usage";
import { GeminiError } from "@/lib/ai/gemini";
import { generateForEditor } from "@/lib/ai/editor";
import { automationFixture } from "./automation-fixture.mjs";
import { network } from "@/lib/images/network";
import { fixture, plan, run, photo, verdict } from "./discovery-fixture.mjs";

test("extra searches default to one, respect a zero limit and stop after a reduction", async () => {
  for (const rounds of [undefined, 0, 2]) {
    const { context, config } = fixture();
    context.pages[0].image_url = null;
    context.website.image_search_rounds = rounds;
    let searches = 0;
    const options = {
      config,
      generate: async (request) => {
        if (!request.search) return plan;
        assert.equal(request.model, IMAGE_SEARCH_MODEL);
        searches++;
        return { candidates: [] };
      },
    };
    const result = await run(context, options);
    assert.equal(searches, rounds ?? 1);
    assert.equal(result.image, null);
    context.website.image_search_rounds = 0;
    const reduced = await discoveryStep(
      context,
      { mode: "web_test", round: 1, brief: plan, rejected: [], seen: [] },
      assert.fail,
      { config, generate: assert.fail },
    );
    assert.match(reduced.warnings[0], /round limit/);
  }
});

test("an unaffordable Google reservation still permits a single public photo search and a budgeted screen", async () => {
  const { context, config } = fixture();
  context.pages[0].image_url = null;
  const actions = [];
  const net = network(async (url) => {
    if (url.pathname === "/robots.txt") return { status: 404 };
    if (url.hostname === "upload.wikimedia.org") return { status: 200, raw: await photo() };
    if (url.hostname === "wordpress.com") return { status: 404 };
    assert.equal(url.hostname, "api.wikimedia.org");
    if (url.pathname.endsWith("/search/page")) {
      actions.push("catalog");
      assert.equal(url.searchParams.get("q"), "Care filetype:bitmap");
      return {
        status: 200,
        body: JSON.stringify({ pages: [{ key: "File:Clinic.jpg", excerpt: "<b>Clinical</b> care" }] }),
      };
    }
    return {
      status: 200,
      body: JSON.stringify({
        file_description_url: "//commons.wikimedia.org/wiki/File:Clinic.jpg",
        original: { url: "https://upload.wikimedia.org/clinic.jpg", width: 1280, height: 720 },
      }),
    };
  });
  const result = await run(context, {
    config,
    net,
    generate: async (request) => {
      if (request.search) {
        actions.push("reservation");
        throw new ImageLimit({ code: "PN004", message: "Per-image AI limit reached." });
      }
      if (request.previews) {
        actions.push("screen");
        return verdict();
      }
      return plan;
    },
  });
  assert.deepEqual(actions, ["reservation", "catalog", "screen"]);
  assert.equal(result.image.source_url, "https://commons.wikimedia.org/wiki/File:Clinic.jpg");
  assert.equal(result.image.internal_test, true);
});

test("image limits stop selection without deferring drafting, re-generating or saving a partial choice", async () => {
  for (const code of ["PN004", "PN005", "PN006"]) {
    const { context, config, files } = fixture();
    const result = await run(
      context,
      {
        config,
        net: { download: () => photo() },
        generate: async (request) => {
          if (!request.previews) return { ...plan, conceptual: true };
          throw new ImageLimit({ code, message: "Image limit reached." });
        },
      },
      assert.fail,
    );
    assert.equal(result.image, null);
    assert.equal(result.fallback, undefined);
    assert.match(result.warnings[0], /Image limit reached/);
    assert.equal(files.size, 0);
  }
});

test("editor and worker reservations use different scopes and preserve ordinary budget errors", async () => {
  let params;
  const db = {
    rpc: async (name, args) => {
      assert.equal(name, "reserve_image_ai_call");
      params = args;
      return { data: [{ id: "reservation" }] };
    },
  };
  await reserveImageCall(db, "site", { operation_name: "screen" }, { job: { id: "j" }, worker: "w" });
  assert.deepEqual(params, {
    target_job: "j",
    worker: "w",
    editor_request: null,
    target_website: "site",
    operation_name: "screen",
  });
  await reserveImageCall(db, "site", { operation_name: "search" }, { editorRequest: "editor" });
  assert.equal(params.target_job, null);
  assert.equal(params.editor_request, "editor");
  for (const code of ["PN004", "PN005", "PN006"])
    await assert.rejects(
      reserveImageCall({ rpc: async () => ({ error: { code, message: "limit" } }) }, "site", {}),
      ImageLimit,
    );
  const error = { message: "Network AI budget would be exceeded" };
  assert.equal((await reserveImageCall({ rpc: async () => ({ error }) }, "site", {})).error, error);
});

test("a refused worker or editor image reservation cannot start a paid Gemini request", async (t) => {
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: "https://example.test",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test",
    SUPABASE_SECRET_KEY: "test",
    CREDENTIALS_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
    GEMINI_API_KEY: "test",
  };
  const original = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(env)) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });
  Object.assign(process.env, env);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url.split(":").at(-1));
    return Response.json({ totalTokens: 120 });
  });
  const db = automationFixture({ ai_usage: [] });
  const reservations = [];
  db.rpc = async (name, args) => {
    assert.equal(name, "reserve_image_ai_call");
    reservations.push([args.target_job, args.editor_request, args.operation_name, args.maximum_output_tokens]);
    return { error: { code: "PN004", message: "Per-image AI limit reached." } };
  };
  const job = { id: "draft", website_id: "site", step: "illustrate" };
  const request = {
    model: "gemini-test",
    operation: "search",
    search: true,
    prompt: "example",
    assertControls: async () => {},
  };
  await assert.rejects(generateForJob(db, job, "worker", request), ImageLimit);
  await assert.rejects(
    generateForJob(db, { ...job, step: "reillustrate" }, "worker", {
      ...request,
      operation: "illustrate",
      image: true,
      search: false,
    }),
    ImageLimit,
  );
  await assert.rejects(
    generateForEditor(db, "site", { ...request, imageRequest: "session", maxOutputTokens: 2048 }),
    ImageLimit,
  );
  assert.deepEqual(calls, ["countTokens", "countTokens", "countTokens"]);
  assert.deepEqual(reservations, [
    ["draft", null, "search", 2048],
    ["draft", null, "illustrate", 4096],
    [null, "session", "search", 2048],
  ]);
});

test("image grounding bills the prompt once even if Google reports multiple queries", () => {
  assert.equal(IMAGE_SEARCH_MODEL, "gemini-2.5-flash-lite");
  assert.equal(imageSearchUnits(IMAGE_SEARCH_MODEL, 4), 1);
  assert.equal(imageSearchUnits("gemini-3.8-flash", 4), 4);
});

test("a project without the fixed-price model still searches and screens real public pages", async () => {
  const { context, config } = fixture();
  context.pages[0].image_url = null;
  context.job.state.skipped_pages = [
    { url: "https://health.test/care", reason: "Published 2020-01-01, before this story" },
    { url: "https://private.test/page", reason: "Login page" },
  ];
  const seen = [];
  const net = network(async (url) => {
    if (url.pathname === "/robots.txt") return { status: 404 };
    seen.push(url.href);
    if (url.hostname === "api.wikimedia.org") return { status: 429 };
    if (url.hostname === "wordpress.com")
      return {
        status: 200,
        body: "<rss><channel><item><title>Clinic</title><link>https://clinic.test/gallery</link></item></channel></rss>",
      };
    if (url.pathname === "/care") return { status: 403 };
    if (url.pathname === "/gallery")
      return { status: 200, headers: { "content-type": "text/html" }, body: '<main><img src="/visit.jpg"></main>' };
    if (url.pathname === "/visit.jpg") return { status: 200, raw: await photo() };
    throw Error("Unexpected request");
  });
  const result = await run(context, {
    config,
    net,
    generate: async (req) => {
      if (req.search) throw new GeminiError("Gemini returned HTTP 404");
      return req.previews ? verdict() : plan;
    },
  });
  assert.equal(result.image.source_url, "https://clinic.test/gallery");
  assert.ok(seen.includes("https://wordpress.com/tag/clinic/feed/"));
  assert.ok(seen.includes("https://health.test/care"));
  assert.doesNotMatch(seen.join(" "), /private.test|Unpublished|Private/);
  assert.equal(context.pages.length, 1);
});
