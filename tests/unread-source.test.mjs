import assert from "node:assert/strict";
import { test } from "node:test";
import { pastedPage, unreadSource } from "@/lib/automation/unread-source";
import { staleVerdict } from "@/lib/automation/warning-feedback";

test("the URL a Re-check could not read warning names", () => {
  const url = "https://intl.support.nothing.tech/hc/en-001/articles/essential-space";
  assert.equal(unreadSource(`Re-check could not read ${url}: Page returned HTTP 403. Claims resting on it…`), url);
  assert.equal(unreadSource("Re-check did not read https://a.test/x: it reads 7 sources at most"), null);
  assert.equal(unreadSource("AI verification did not pass"), null);
});

test("pasted text is kept like a page read before, so Re-check reuses it", () => {
  const page = pastedPage("https://www.motor1.com/news/1/mustang", "  Ford teased\n\nthe   Cobra badge. ");
  assert.equal(page.text, "Ford teased the Cobra badge.");
  assert.equal(page.publisher, "motor1.com");
  assert.ok("image_url" in page);
});

test("a verdict on AI verification did not pass covers only the check it was given on (PM review 3 Dec)", () => {
  const row = { warning: "AI verification did not pass", updated_at: "2026-12-03T09:00:00.123456+00:00" };
  assert.equal(staleVerdict(row, "2026-12-03T10:00:00.000Z"), true);
  assert.equal(staleVerdict(row, "2026-12-03T08:00:00.000Z"), false);
  assert.equal(staleVerdict(row, undefined), false);
  assert.equal(staleVerdict({ ...row, warning: "Verification: the date is wrong" }, "2026-12-03T10:00:00.000Z"), false);
});
