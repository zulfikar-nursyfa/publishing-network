import test from "node:test";
import assert from "node:assert/strict";
import { capacity, duration, pipelineSummary } from "@/lib/pipeline";

const report = {
  now: "2026-12-14T10:00:00Z",
  queue: { ready: 1, oldest: "2026-12-14T09:40:00Z" },
  budget: { cap: 70, spent: 62, held: 8 },
  daily: [
    { drafts: 5, failed: 1, retries: 3, attempts: 12, measured: 1 },
    { drafts: 3, failed: 1, recheck_failed: 2, rechecked: 4 },
    { drafts: null, failed: null },
  ],
};

test("Draft outcomes exclude rechecks, retries and empty days", () => {
  const totals = pipelineSummary(report);
  assert.equal(totals.failureRate, "20%");
  assert.equal(totals.drafts, 8);
  assert.equal(totals.recheckFailed, 2);
  assert.equal(totals.remaining, 0);
  assert.equal(totals.stalled, true);
  assert.equal(duration(totals.oldest), "20m");
  assert.equal(duration(20160), "5h 36m");
  assert.equal(duration(169.8), "2m 50s");
  assert.equal(pipelineSummary({ ...report, lastProgress: "2026-12-14T09:58:00Z" }).stalled, false);
});

test("No work, no limit and no timings stay distinct from zero", () => {
  const totals = pipelineSummary({ ...report, queue: { ready: 0, budget: 2 }, daily: [], budget: { cap: null } });
  assert.equal(totals.failureRate, "—");
  assert.equal(totals.stalled, false);
  assert.equal(totals.remaining, null);
  assert.equal(duration(null), "—");
  assert.equal(duration(0), "0s");
});

test("Planner uses measured completions only, with the seven-step minimum before instrumentation", () => {
  const { attempts, measured } = pipelineSummary(report);
  assert.deepEqual(capacity(attempts, measured, 180, 2), { steps: 12, slots: 2880, demand: 2160, ceiling: 240 });
  assert.equal(capacity(0, 0, 180, 1).ceiling, 205);
  assert.equal(capacity(1, 1, 180, 1).steps, 7);
});
