import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { articleImageProblem } from "@/lib/automation/approval";
import { pickImage } from "@/lib/automation/drafting/illustrate";
import { tickDraftJobs } from "@/lib/automation/jobs";
import { automationFixture } from "./automation-fixture.mjs";

test("review submission requires this article's featured image for both manual and automated work", async () => {
  const images = [
    { article_id: "a", website_id: "site", role: "inline" },
    { article_id: "a", website_id: "site", role: "option" },
    { article_id: "a", website_id: "other", role: "featured" },
    { article_id: "b", website_id: "site", role: "featured" },
  ];
  const db = automationFixture({ article_images: images });
  const submit = (origin) => articleImageProblem(db, { id: "a", website_id: "site", origin }, { submitting: true });
  for (const origin of ["manual", "automated"]) assert.match(await submit(origin), /before submitting/);
  images.push({ article_id: "a", website_id: "site", role: "featured", image_identity: "url:https://photo.test/a" });
  assert.equal(await submit("manual"), null);
  assert.equal(await submit("automated"), null);
});

test("reservation limits defer source selection and generation without switching providers", async () => {
  const ctx = {
    db: { rpc: async () => ({ data: false }) },
    article: { website_id: "site" },
    sources: [],
    story: { image_url: "https://photo.test/story.jpg" },
    job: { state: {} },
  };
  for (const scope of ["Website", "Network"]) {
    const error = new Error(scope + " AI budget would be exceeded");
    const blocked = async () => {
      throw error;
    };
    await assert.rejects(pickImage(ctx, assert.fail, { source: blocked, generate: assert.fail }), error);
    await assert.rejects(pickImage({ ...ctx, story: {} }, assert.fail, { generate: blocked }), error);
  }
  assert.deepEqual(ctx.job.state, {});
});

test("a pending illustration survives repeated budget waits and resumes screening on the same step", async () => {
  const path = "site/a/pending.jpg";
  const job = {
    id: "job",
    story_id: "story",
    website_id: "site",
    status: "queued",
    step: "illustrate",
    attempt_count: 0,
    max_attempts: 1,
    state: {
      article_id: "a",
      draft: { title: "Schools" },
      illustration_retry: true,
      rejected_images: [{ identity: "file:old", hashes: [] }],
      pending_illustration: { storage_path: path, hashes: [] },
    },
  };
  const original = structuredClone(job.state);
  const website = { id: "site", ai_model: "test", automation_mode: "review", monthly_ai_budget_usd: 1 };
  const db = automationFixture({
    websites: [website],
    network_settings: [{ monthly_ai_budget_usd: null }],
    story_candidates: [{ id: "story", website_id: "site", status: "selected" }],
    jobs: [job],
    categories: [],
    content_sources: [],
    website_ai_spend: [{ website_id: "site", estimated_cost_usd: 2, reserved_cost_usd: 0 }],
  });
  const bytes = await sharp({ create: { width: 1280, height: 720, channels: 3, background: "navy" } })
    .jpeg()
    .toBuffer();
  db.storage = {
    from: () => ({
      download: async (key) => {
        assert.equal(key, path);
        return { data: new Blob([bytes]) };
      },
      remove: assert.fail,
    }),
  };
  db.rpc = async (name, { worker }) => {
    if (name === "featured_image_used_elsewhere") return { data: false };
    assert.equal(name, "claim_draft_job");
    Object.assign(job, {
      status: "running",
      locked_by: worker,
      locked_until: new Date(Date.now() + 120000).toISOString(),
    });
    job.attempt_count++;
    return { data: [structuredClone(job)] };
  };
  // A cached positive screen is usable once controls permit the step. No provider or live project is contacted.
  const from = db.from;
  db.from = (table) => {
    if (table !== "ai_usage") return from(table);
    const cached = {
      select: () => cached,
      eq: () => cached,
      order: () => cached,
      limit: () => cached,
      maybeSingle: async () => ({
        data: { result: { candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"choice":1}' }] } }] } },
      }),
    };
    return cached;
  };
  let since;
  for (let i = 0; i < 2; i++) {
    const before = Date.now();
    assert.equal((await tickDraftJobs(db)).outcome, "deferred");
    assert.equal(job.status, "queued");
    assert.equal(job.step, "illustrate");
    assert.equal(job.waiting_kind, "budget");
    assert.equal(job.attempt_count, 0);
    assert.equal(job.locked_by, null);
    assert.ok(Date.parse(job.run_after) >= before + 300000);
    since ??= job.waiting_since;
    assert.ok(since);
    assert.equal(job.waiting_since, since);
    assert.deepEqual(job.state, original);
  }
  website.monthly_ai_budget_usd = 5;
  await tickDraftJobs(db);
  assert.equal(job.step, "create_article");
  assert.equal(job.waiting_kind, null);
  assert.equal(job.waiting_since, null);
  assert.equal(job.last_error, null);
  assert.equal(job.state.pending_illustration, undefined);
  assert.deepEqual(job.state.images, [{ storage_path: path, role: "featured" }]);
  assert.deepEqual(job.state.rejected_images, original.rejected_images);
});
