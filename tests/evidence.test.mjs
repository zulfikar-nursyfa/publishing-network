import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import {
  articleHtml,
  collectEvidence,
  pageKey,
  isFetchableUrl,
  isPublicIPv4,
  isSectionPage,
  publishedAt,
  readResearchResponse,
  robotsAllows,
} from "@/lib/automation/evidence";
import { plainEvidence } from "@/lib/automation/page-text";

const text = "A publicly available statement about the announcement. ".repeat(10);
const page = (body, headers = {}) => ({ status: 200, headers: { "content-type": "text/html", ...headers }, body });
const robotsMissing = { status: 404, headers: {}, body: "" };
// Fake network: robots.txt plus a map of page URLs to responses.
const fakeRequest =
  (pages, robots = robotsMissing) =>
  async (url) =>
    url.pathname === "/robots.txt" ? robots : (pages[url.href] ?? { status: 404, headers: {}, body: "" });
const sources = [
  { id: "src", name: "Official Newsroom", url: "https://news.example.test/", kind: "newsroom", active: true },
];

test("only plain HTTPS URLs and public addresses are fetched", () => {
  assert.ok(isFetchableUrl("https://example.test/a"));
  assert.ok(!isFetchableUrl("http://example.test/a"));
  assert.ok(!isFetchableUrl("https://user:pass@example.test/"));
  assert.ok(!isFetchableUrl("https://example.test:8443/"));
  assert.ok(isPublicIPv4("8.8.8.8"));
  for (const address of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "192.168.1.1", "172.16.0.1"])
    assert.ok(!isPublicIPv4(address));
});

test("robots.txt: our group wins over *, longest rule wins", () => {
  const robots =
    "User-agent: *\nDisallow: /\n\nUser-agent: PublishingNetworkBot\nDisallow: /private\nAllow: /private/press";
  assert.ok(robotsAllows(robots, "/news/story"));
  assert.ok(!robotsAllows(robots, "/private/x"));
  assert.ok(robotsAllows(robots, "/private/press/release"));
  assert.ok(!robotsAllows("User-agent: *\nDisallow: /", "/anything"));
  assert.ok(robotsAllows("User-agent: GPTBot\nDisallow: /", "/anything"));
  assert.ok(!robotsAllows("User-agent: *\nDisallow: /*.pdf$", "/file.pdf"));
});

test("publication dates are read from article metadata", () => {
  assert.equal(
    publishedAt('<meta property="article:published_time" content="2026-10-06T09:00:00Z">'),
    "2026-10-06T09:00:00.000Z",
  );
  assert.equal(
    publishedAt(
      '<script type="application/ld+json">{"@type":"NewsArticle","datePublished":"2026-10-05T10:00:00Z"}</script>',
    ),
    "2026-10-05T10:00:00.000Z",
  );
  assert.equal(
    publishedAt('<article><header><h1>Release</h1><time datetime="2026-10-04"></time></header></article>'),
    "2026-10-04T00:00:00.000Z",
  );
  assert.equal(publishedAt("<p>no date</p>"), null);
});

test("the source article uses its headline date instead of a related story's time tag", async () => {
  const url = "https://publisher.example.test/story";
  const related = '<a href="/related"><time datetime="2026-11-17">Nov 17</time></a>';
  const html = `<nav>${related}</nav><main><article><div><p class="text-meta text-primary-100">December 2, 2026</p><h1>The current story</h1></div><p>${text}</p><div>${related}</div></article></main>`;
  const result = await collectEvidence(url, [], { requestImpl: fakeRequest({ [url]: page(html) }) });
  assert.equal(result.published_at, "2026-12-02T00:00:00.000Z");
  assert.equal(publishedAt(html.replace("December 2, 2026", "By an author"), url), null);
});

test("structured dates belong to the matching article rather than other articles in the graph", () => {
  const url = "https://publisher.example.test/story";
  const articles = [
    { "@type": "NewsArticle", url: "https://publisher.example.test/related", datePublished: "2026-11-17" },
    { "@type": "NewsArticle", mainEntityOfPage: { "@id": `${url}/` }, datePublished: "2026-12-02" },
  ];
  const html = (graph) => `<script type="application/ld+json">${JSON.stringify({ "@graph": graph })}</script>`;
  assert.equal(publishedAt(html(articles), url), "2026-12-02T00:00:00.000Z");
  assert.equal(publishedAt(html(articles.slice(0, 1)), url), null);
});

test("a configured newsroom page is collected as an official source", async () => {
  const url = "https://news.example.test/release";
  const result = await collectEvidence(url, sources, {
    requestImpl: fakeRequest({
      [url]: page(`<title>Release</title><script>ignore</script><article>${text}</article>`),
    }),
  });
  assert.equal(result.primary, true);
  assert.equal(result.publisher, "Official Newsroom");
  assert.ok(!result.text.includes("ignore"));
});

test("any public news page can be read; unknown sites are not official", async () => {
  const url = "https://outlet.example.test/story";
  const result = await collectEvidence(url, sources, {
    requestImpl: fakeRequest({ [url]: page(`<article>${text}</article>`) }),
  });
  assert.equal(result.primary, false);
  assert.equal(result.publisher, "outlet.example.test");
});

test("search redirect links are followed to the real page, each hop checked", async () => {
  const redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc";
  const target = "https://outlet.example.test/story";
  const request = fakeRequest({
    [redirect]: { status: 302, headers: { location: target }, body: "" },
    [target]: page(`<article>${text}</article>`),
  });
  assert.equal((await collectEvidence(redirect, [], { requestImpl: request })).url, target);
  const toPrivate = fakeRequest({ [redirect]: { status: 302, headers: { location: "http://127.0.0.1/" }, body: "" } });
  await assert.rejects(collectEvidence(redirect, [], { requestImpl: toPrivate }), /Only HTTPS/);
});

test("robots.txt refusals, paywalls and thin pages are skipped", async () => {
  const url = "https://outlet.example.test/story";
  const blocked = { status: 200, headers: {}, body: "User-agent: *\nDisallow: /" };
  await assert.rejects(
    collectEvidence(url, [], { requestImpl: fakeRequest({ [url]: page(`<article>${text}</article>`) }, blocked) }),
    /robots\.txt/,
  );
  const paywalled = `<script type="application/ld+json">${JSON.stringify({ "@type": "NewsArticle", isAccessibleForFree: false })}</script><article>${text}</article>`;
  await assert.rejects(collectEvidence(url, [], { requestImpl: fakeRequest({ [url]: page(paywalled) }) }), /Paywalled/);
  await assert.rejects(
    collectEvidence(url, [], { requestImpl: fakeRequest({ [url]: page("<article>short</article>") }) }),
    /too little/,
  );
});

test("bot checks and CAPTCHA pages are skipped (PM review 22 Nov)", async () => {
  const url = "https://outlet.example.test/story";
  const challenge = "https://outlet.example.test/bot-challenge?destpath=%2Fstory";
  const captcha = `<title>Are you a Human or Bot | Outlet</title><main>Confirm you are a human, not a bot, to continue browsing this website. Math question 3 + 8 = Solve this simple math problem and enter the result. ${text}</main>`;
  const request = fakeRequest({
    [url]: { status: 302, headers: { location: challenge }, body: "" },
    [challenge]: page(captcha),
  });
  await assert.rejects(collectEvidence(url, [], { requestImpl: request }), /Bot check or CAPTCHA/);
  const plain = fakeRequest({ [url]: page(captcha.replace("bot-challenge", "x")) });
  await assert.rejects(collectEvidence(url, [], { requestImpl: plain }), /Bot check or CAPTCHA/);
});

test("downloads over 8 MiB are rejected without being treated as retryable", async () => {
  const response = (chunks, headers = {}) =>
    Object.assign(Readable.from(chunks), { statusCode: 200, headers: { "content-type": "text/html", ...headers } });
  const oversize = (error) => !error.retryable && /8 MiB/.test(error.message);
  await assert.rejects(readResearchResponse(response([], { "content-length": String(9 * 1024 * 1024) })), oversize);
  await assert.rejects(
    readResearchResponse(response(Array.from({ length: 9 }, () => Buffer.alloc(1024 * 1024)))),
    oversize,
  );
});

test("page text decodes HTML entities (PM review 19 Nov)", () => {
  assert.equal(
    plainEvidence("<p>valoris&#233; &#xE0; 6,8 milliards &ndash; MBA&rsquo;s report &amp;#233; &bogus; &#0;</p>"),
    "valorisé à 6,8 milliards – MBA’s report &#233; &bogus; &#0;",
  );
});

test("an error names the page that refused, not the search redirect that led there", async () => {
  const redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc";
  const target = "https://blocked.example.test/story";
  const request = fakeRequest({
    [redirect]: { status: 302, headers: { location: target }, body: "" },
    [target]: { status: 202, headers: {}, body: "" },
  });
  await assert.rejects(collectEvidence(redirect, [], { requestImpl: request }), (error) => {
    assert.equal(error.message, "Page returned HTTP 202");
    assert.equal(error.url, target);
    return true;
  });
});

test("tracking parameters, fragments and a trailing slash do not make a different page", () => {
  const plain = pageKey("https://www.example.test/red-bathroom");
  assert.equal(pageKey("https://example.test/red-bathroom/?utm_source=RSS&utm_medium=feed#top"), plain);
  assert.notEqual(pageKey("https://example.test/red-bathroom?id=2"), plain);
});

test("differently encoded links to one Arabic article are one page (PM review 30 Nov)", () => {
  const key = pageKey("https://aitnews.com/2026/11/%D8%A3%D9%88%D8%A8%D9%86/");
  assert.equal(pageKey("https://aitnews.com/2026/11/%d8%a3%d9%88%d8%a8%d9%86"), key);
  assert.equal(pageKey("https://aitnews.com/2026/11/أوبن"), key);
});

test("home and section pages are told apart from articles (PM review 30 Nov)", () => {
  assert.ok(isSectionPage("https://filipinotimes.net/entertainment/"));
  assert.ok(isSectionPage("https://brutalist.report/"));
  assert.ok(isSectionPage("https://aitnews.com/%D8%AA%D9%82%D9%86%D9%8A%D8%A9/"));
  assert.ok(!isSectionPage("https://gulfnews.com/uae/big-ticket-launches-make-it-happen-1.500749066"));
  assert.ok(!isSectionPage("https://www.thelec.net/news/articleView.html?idxno=15908"));
  assert.ok(!isSectionPage("https://support.google.com/googleplay/android-developer/answer/17594752"));
  assert.ok(isSectionPage("https://newsroom.bmwgroup.com/emea/en-ae/"));
});

test("a page whose <article> elements are only teaser cards is read from its body (PM review 2 Dec)", () => {
  const story = "Power front driver's seats are now standard across all four-door trims SR5 and above. ".repeat(5);
  const html =
    `<ul class="menu">${"<li>Camry Corolla Sienna</li>".repeat(2000)}</ul>` +
    `<article class="post-hero">The 2027 Toyota Tacoma</article>` +
    `<div class="story-page--article-body post"><p>${story}</p>` +
    `<article class="related">Toyota Enhances the 2027 Sienna</article></div>`;
  const text = plainEvidence(articleHtml(html));
  assert.match(text, /four-door trims SR5 and above/);
  assert.doesNotMatch(text, /Sienna/);
});

test("WordPress VIP hosts are public; the reserved 192.0.0.x and 192.0.2.x are not (PM review 30 Nov)", () => {
  assert.ok(isPublicIPv4("192.0.66.72"));
  assert.ok(isPublicIPv4("192.2.10.1"));
  assert.ok(!isPublicIPv4("192.0.2.5"));
  assert.ok(!isPublicIPv4("192.0.0.8"));
});

test("a journal redirect to a login screen is not article evidence even with long menus", async () => {
  const journal = "https://journal.example.test/paper";
  const portal = "https://portal.example.test/Catalogue/University";
  const requestImpl = fakeRequest({
    [journal]: { status: 302, headers: { location: portal } },
    [portal]: page(
      `<title>University</title>OasisLMS Login Email Password Logging In… Forgot Password ${"My Courses Catalog Menu ".repeat(20)}`,
    ),
  });
  await assert.rejects(collectEvidence(journal, [], { requestImpl }), /Login page/);
});
