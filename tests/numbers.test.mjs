import assert from "node:assert/strict";
import { test } from "node:test";
import { numberPhrases } from "@/lib/automation/numbers";
import { unsourcedFigures } from "@/lib/automation/text-checks";

const values = (text) => [...new Set(numberPhrases(text).map(({ value }) => value))];
const has = (text, ...expected) => {
  const found = values(text);
  for (const value of expected) assert.ok(found.includes(value), `${value} not in ${found} for "${text}"`);
};
const source = (text) => [{ url: "https://news.example.test/a", text }];
const body = (text) => ({ title: "Report", excerpt: "", body: text });

test("numbers written in words, scales and Arabic give their values", () => {
  assert.deepEqual(values("twenty in-depth interviews and forty-five surveys"), ["20", "45"]);
  assert.deepEqual(values("two hundred firms; one hundred and twelve staff"), ["200", "112"]);
  has("eleven thousand seven hundred and twelve applicants", "11712");
  has("تقدم 11 ألفًا و712 مواطنًا", "11712");
  has("بلغ 2 مليون و300 ألف زائر", "2300000");
  assert.deepEqual(values("عشرين مقابلة و خمسة وعشرون مشروعا"), ["20", "25"]);
  has("ثلاثمئة شركة و650 ألف درهم", "300", "650000");
  has("Trade reached $15.6bn and 2.5 million visitors", "15600000000", "2500000");
  has("nine in ten clients", "90");
  has("تسعة من كل عشرة عملاء", "90");
});

test("separate figures are not added together", () => {
  assert.deepEqual(values("between 2020 and 2025"), ["2020", "2025"]);
  assert.deepEqual(values("20, 30 and 40"), ["20", "30", "40"]);
  assert.deepEqual(values("in 2020 5 firms"), ["2020", "5"]);
  assert.deepEqual(values("a 5 m wall"), ["5"]);
  assert.deepEqual(values("2 million 3 million"), ["2000000", "3000000"]);
});

test("a figure the sources write another way is sourced, both ways round", () => {
  const evidence = source("Two hundred firms, عشرين مقابلة, 2 مليون و300 ألف visitors and nine in ten clients.");
  assert.deepEqual(
    unsourcedFigures(body("200 firms, 20 interviews, 2,300,000 visitors, 90% of clients."), evidence),
    [],
  );
  assert.deepEqual(unsourcedFigures(body("650 ألف درهم"), source("AED650,000")), []);
  assert.deepEqual(unsourcedFigures(body("AED650,000"), source("650 ألف درهم")), []);
  assert.deepEqual(unsourcedFigures(body("201 firms and 21 interviews"), evidence), ["201", "21"]);
});
