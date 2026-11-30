import assert from "node:assert/strict";
import test from "node:test";
import { movesOn, retrySlotLater, runSlots } from "../src/lib/automation/scheduler.js";

const slotAt = "2026-11-04T20:00:00.000Z";
const at = (minutes) => Date.parse(slotAt) + minutes * 60_000;
const networkFailure = { outcome: "failed", error: "Could not reach WordPress: fetch failed", retryable: true };

test("temporary failures retry while the slot window has room for another lease", () => {
  assert.equal(retrySlotLater(networkFailure, slotAt, at(2)), true);
  assert.equal(retrySlotLater(networkFailure, slotAt, at(19)), true);
  assert.equal(retrySlotLater(networkFailure, slotAt, at(20)), false);
});

test("permanent failures and other outcomes finish the slot", () => {
  assert.equal(retrySlotLater({ ...networkFailure, retryable: false }, slotAt, at(2)), false);
  assert.equal(retrySlotLater({ outcome: "blocked", reason: "Paused" }, slotAt, at(2)), false);
  assert.equal(retrySlotLater({ outcome: "published" }, slotAt, at(2)), false);
});

test("a publishing failure moves the slot on to its next article; a block ends the slot", () => {
  assert.equal(movesOn({ outcome: "failed", error: "Category is not linked to WordPress" }), true);
  assert.equal(movesOn({ outcome: "attempts_exhausted", attempts: 4 }), true);
  assert.equal(movesOn({ outcome: "blocked", reason: "WordPress connection needs attention" }), false);
  assert.equal(movesOn({ outcome: "published" }), false);
});

test("finished slots do not use up the per-run cap, so later websites still get their slot", async () => {
  const sites = Array.from({ length: 14 }, (_, i) => i);
  const ran = [];
  // The first 10 slots already finished earlier in the window, so claiming them returns nothing.
  const slots = await runSlots(sites, async (i) => (ran.push(i), i < 10 ? null : { site: i }), Date.now() + 60_000);
  assert.equal(ran.length, 14);
  assert.deepEqual(
    slots.map((s) => s.site),
    [10, 11, 12, 13],
  );
});

test("at most 10 claimed slots run per cron run", async () => {
  const slots = await runSlots(
    Array.from({ length: 14 }, (_, i) => i),
    async (i) => ({ site: i }),
    Date.now() + 60_000,
  );
  assert.equal(slots.length, 10);
});
