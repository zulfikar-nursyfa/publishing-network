import assert from "node:assert/strict";
import { test } from "node:test";
import { listContext, websiteListContext, filterWebsiteChoices, readList } from "@/lib/lists";
import { websiteList, globalArticleList, storyList, userList, failedJobList } from "@/lib/list-configs";
import { listHref, clearListHref } from "@/lib/list-params";
import { networkHref, networkParam, sitesInNetwork } from "@/lib/network-filter";
import { buildCostReport } from "@/lib/cost-report";
import { loadStatusReport } from "@/lib/status-report";
import { loadWeeklyReport } from "@/lib/weekly-report";

const health = "11111111-1111-4111-8111-111111111111";
const general = "22222222-2222-4222-8222-222222222222";
const empty = "33333333-3333-4333-8333-333333333333";
const niches = [
  { id: "heart", network_id: health },
  { id: "business", network_id: general },
  { id: "eyes", network_id: health },
];
const websites = [
  { id: "a", niche: niches[0] },
  { id: "b", niche: niches[1] },
  { id: "c", niche: niches[2], archived_at: "2026-01-01" },
  { id: "d", niche: null },
];
const tables = {
  networks: [
    { id: health, name: "Health" },
    { id: general, name: "General" },
    { id: empty, name: "Empty" },
  ],
  niches,
  websites,
  website_period_report: [
    { website_id: "a", published_manual: 2 },
    { website_id: "b", published_manual: 4 },
  ],
  article_list: websites.map(({ id }) => ({ website_id: id, status: "in_review" })),
  website_status_counts: websites.map(({ id }) => ({ website_id: id, kind: "article", status: "in_review", total: 1 })),
};
function from(name) {
  return {
    select() {
      return this;
    },
    order() {
      return this;
    },
    or() {
      return this;
    },
    not() {
      return this;
    },
    range() {
      return { data: tables[name] ?? [] };
    },
  };
}
const db = { from, rpc: from };
function recorder() {
  const calls = [];
  const query = new Proxy(
    {},
    {
      get(_, key) {
        return (...args) => {
          calls.push([key, ...args]);
          return key === "range" ? { data: [], count: 60 } : query;
        };
      },
    },
  );
  return { query, calls };
}

test("all four website views scope the query by niche before pagination and preserve the selected tab on clear", async () => {
  for (const status of ["active", "archived", "all", "wordpress"]) {
    const { state, niches } = await websiteListContext(
      db,
      { status, network: health, language: "ar", page: "2" },
      websiteList,
    );
    assert.deepEqual(
      niches.map((n) => n.id),
      ["heart", "eyes"],
    );
    const { query, calls } = recorder();
    await readList(() => query, state);
    assert.deepEqual(calls[0], ["in", "niche_id", ["heart", "eyes"]]);
    assert.deepEqual(calls[1], ["eq", "language", "ar"]);
    assert.deepEqual(calls.at(-1), ["range", 24, 47]);
    const href = new URL(listHref("/websites", state, { status: "wordpress" }), "https://example.org");
    assert.equal(href.searchParams.get("network"), health);
    assert.equal(href.searchParams.has("page"), false);
    assert.equal(clearListHref("/websites", state), status === "active" ? "/websites" : "/websites?status=" + status);
  }
});

test("global lists restrict both results and dependent choices while retaining all website assignments", async () => {
  for (const config of [globalArticleList, storyList, failedJobList, userList]) {
    const { state, websites: choices, allWebsites } = await listContext(db, { network: health }, config);
    assert.deepEqual(
      choices.map((s) => s.id),
      ["a", "c"],
    );
    assert.deepEqual(allWebsites, websites);
    const { query, calls } = recorder();
    await readList(() => query, state);
    assert.deepEqual(calls[0], ["in", config === userList ? "website_members.website_id" : "website_id", ["a", "c"]]);
    filterWebsiteChoices(query, state);
    assert.deepEqual(calls.at(-1), ["in", "website_id", ["a", "c"]]);
  }
});

test("empty networks return zero rows and invalid input falls back to all websites including unassigned ones", async () => {
  const { state } = await websiteListContext(db, { network: empty, page: "4" }, websiteList);
  const result = await readList(() => assert.fail("empty network must not fetch all rows"), state);
  assert.equal(result.count, 0);
  assert.equal(state.page, 1);
  assert.equal(networkParam([health, general]), "all");
  assert.deepEqual(sitesInNetwork(websites, networkParam("bogus")), websites);
  assert.equal(networkHref("/status/export?type=issues", health), "/status/export?type=issues&network=" + health);
});

test("reports include only selected websites and preserve the original share of common costs", async () => {
  const status = await loadStatusReport(db, health);
  assert.equal(status.totals.in_review, 1);
  assert.deepEqual(
    status.issues.map((issue) => issue.websiteId),
    ["a"],
  );
  const weekly = await loadWeeklyReport(db, "2026-12-07", health);
  assert.equal(weekly.totals.week.published, 2);
  assert.equal(weekly.totals.previous.published, 2);
  const costs = buildCostReport({
    websites,
    network: health,
    monthCosts: [],
    entries: [{ website_id: null, amount_usd: 12 }],
  });
  assert.equal(costs.totals.networkShare, 4);
  assert.equal(costs.totals.total, 4);
});
