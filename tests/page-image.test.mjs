import assert from "node:assert/strict";
import test from "node:test";
import { pageImage } from "../src/lib/automation/page-text.js";
import { imageCandidate } from "../src/lib/automation/drafting/illustrate.js";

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

test("imageCandidate prefers the feed image, then the first page image, else null", () => {
  const source = { name: "Feed" };
  const pages = [
    { url: "https://a.com/1", publisher: "A", image_url: null },
    { url: "https://b.com/2", publisher: "B", image_url: "https://b.com/i.jpg" },
  ];
  assert.equal(
    imageCandidate({ image_url: "https://f.com/i.jpg", url: "https://f.com" }, source, pages).credit,
    "Feed",
  );
  const fromPage = imageCandidate({ image_url: null }, source, pages);
  assert.deepEqual([fromPage.url, fromPage.credit, fromPage.pageUrl], ["https://b.com/i.jpg", "B", "https://b.com/2"]);
  assert.equal(imageCandidate({ image_url: null }, source, []), null);
});

test("aiWanted: fallback only without a source image, always follows the website setting, off never", async () => {
  const { aiWanted } = await import("../src/lib/automation/drafting/illustrate.js");
  const on = { generate_illustrations: true };
  const off = { generate_illustrations: false };
  assert.deepEqual([aiWanted("fallback", off, false), aiWanted("fallback", on, true)], [true, false]);
  assert.deepEqual(
    [aiWanted("always", off, true), aiWanted("always", on, true), aiWanted("always", off, false)],
    [false, true, true],
  );
  assert.deepEqual([aiWanted("off", on, false), aiWanted("off", on, true)], [false, false]);
});
