import assert from "node:assert/strict";
import { test } from "node:test";
import { draftSchema, researchSchema, verificationSchema } from "@/lib/automation/draft-checks";
import { fitEvidence } from "@/lib/automation/drafting/write";
import { collectEvidence } from "@/lib/automation/evidence";
import {
  addedActions,
  addedCausalLinks,
  addedCurrencies,
  addedSuperlatives,
  droppedFormat,
  droppedQualifiers,
  aiLeftovers,
  relativeDates,
  scaleMismatches,
  textWarnings,
  unknownNames,
  unsourcedDates,
  unsourcedFigures,
  unsourcedQuotes,
  wrongWeekdays,
} from "@/lib/automation/text-checks";

const source = (text) => ({ url: "https://news.example.test/a", text });
const body = (text) => ({ title: "Trade report", excerpt: "", body: text });

test("a figure given a different scale than every source is flagged", () => {
  const evidence = [source("Trade reached $15.6 billion. Visitors rose to 2.5m and 40 مليار درهم was invested.")];
  assert.deepEqual(scaleMismatches(body("Trade reached $15.6 million and 2.5 million visitors came."), evidence), [
    "15.6 million (sources: 15.6 billion)",
  ]);
  assert.deepEqual(scaleMismatches(body("استثمار 40 مليار درهم بقيمة 15.6bn، على بعد 5 m"), evidence), []);
});

test("a currency no source uses is flagged as a possible conversion", () => {
  const evidence = [source("The deal is worth AED 3.67 billion, scanned by QR code. Sr. Vice President spoke.")];
  assert.deepEqual(addedCurrencies(body("The deal is worth $1 billion (AED 3.67 billion)."), evidence), ["dollars"]);
  assert.deepEqual(addedCurrencies(body("Dh3.67 billion, paid by QR code in Abu Dhabi."), evidence), []);
  assert.deepEqual(addedCurrencies(body("بقيمة 3.67 مليار ريال"), evidence), ["riyals"]);
  // PM review 30 Nov: "European" and "court" are not rupees or yuan; prefixed currency words still count.
  assert.deepEqual(addedCurrencies(body("بموجب قوانين المنطقة الاقتصادية الأوروبية والديوان الأميري"), evidence), []);
  assert.deepEqual(addedCurrencies(body("بنحو 2000 روبية وباليوان"), evidence), ["yuan", "rupees"]);
});

test("quotations must appear word for word in a source", () => {
  const evidence = [source('He said: "We are proud to open the new station today," at the ceremony.')];
  const article = body(
    'He said, "we are proud to open the new station." Officials called it «a turning point for the region».',
  );
  assert.deepEqual(unsourcedQuotes(article, evidence), ["a turning point for the region"]);
});

test("capitalised words no source uses are flagged, but not sentence starts or titles", () => {
  const evidence = [source("Hypermedia and AMIT Retail signed the contract with the RTA in Dubai on COP28 day.")];
  const article = body(
    "Hypermedia signed with the RTA in Dubai. Meanwhile, Garmin Chief Executive Officer said Emirati firms joined COP28.",
  );
  assert.deepEqual(unknownNames(article, evidence, "en"), ["Garmin", "Emirati"]);
  assert.deepEqual(unknownNames(article, evidence, "ar"), []);
  assert.deepEqual(unknownNames(article, [source("وقعت الهيئة عقدا مع شركة هايبرميديا في دبي")], "en"), []);
});

test("spelt-out acronyms and plurals of source words are not unknown names (PM review 14 Nov)", () => {
  const evidence = [source("It will appear as a regular listing on the MLS. Rechat Text is a Mac application.")];
  const article = body(
    "Listings then become active on the Multiple Listing Service. The app runs on Macs, and Garmin Listing Partners joined.",
  );
  assert.deepEqual(unknownNames(article, evidence, "en"), ["Garmin", "Partners"]);
  assert.deepEqual(unknownNames(article, [source("A Mac app; listings appear on the portal.")], "en"), [
    "Multiple",
    "Service",
    "Garmin",
    "Partners",
  ]);
});

test("title-case headlines are not read as names, but the body still is", () => {
  const evidence = [source("Hypermedia signed the contract with the RTA in Dubai.")];
  const article = {
    title: "Dubai Expands Tech Ties as Hypermedia Explores Upskilling Launch Across the Region",
    seo_title: "Hypermedia Expands Tech Ties: Upskilling Launch",
    excerpt: "",
    body: "Hypermedia signed with the RTA in Dubai, and Garmin joined.",
  };
  assert.deepEqual(unknownNames(article, evidence, "en"), ["Garmin"]);
});

test("relative dates are flagged in English and Arabic", () => {
  assert.deepEqual(relativeDates(body("Talks ended yesterday and resume next week. Today's figures follow.")), [
    "yesterday",
    "next week",
    "today",
  ]);
  assert.deepEqual(relativeDates(body("انتهت المحادثات أمس وتستأنف الأسبوع المقبل بعد وجبة الغداء.")), [
    "أمس",
    "الأسبوع المقبل",
  ]);
});

test("a weekday that does not match its date is flagged", () => {
  const today = new Date("2026-11-04T00:00:00Z");
  const article = body(
    "On Tuesday, 3 November 2026 and Monday, November 3 the talks began; Wednesday 4 November followed, then Friday, 31 April.",
  );
  assert.deepEqual(wrongWeekdays(article, today), [
    "Friday, 31 April (no such date)",
    "Monday, November 3 (that date is a Tuesday)",
  ]);
  assert.deepEqual(wrongWeekdays(body("عقد الاجتماع يوم الاثنين ٣ نوفمبر ٢٠٢٦ في دبي، والثلاثاء 3 نوفمبر"), today), [
    "الاثنين 3 نوفمبر 2026 (that date is a Tuesday)",
  ]);
});

test("claims of scale must come from a source", () => {
  const evidence = [source("It is the largest port in the region, said the minister.")];
  assert.deepEqual(addedSuperlatives(body("The largest port signed a historic, landmark deal."), evidence), [
    "historic",
    "landmark",
  ]);
  assert.deepEqual(addedSuperlatives(body("وقع المجلس الأعلى اتفاقا تاريخيا"), evidence), ["تاريخي"]);
  assert.deepEqual(addedSuperlatives(body("Dubai is among the top four financial centres."), evidence), [
    "among the top",
  ]);
  const ranked = [source("Dubai ranks among the top four financial centres.")];
  assert.deepEqual(addedSuperlatives(body("Dubai is among the top four financial centres."), ranked), []);
});

test("a capacity, target or estimate written as a result is flagged", () => {
  const evidence = [source("The programme has the capacity to train up to 10,000 learners. About 500 joined in 2025.")];
  assert.deepEqual(
    droppedQualifiers(body("The programme trained 10,000 learners; about 500 joined in 2025."), evidence),
    ['10000 (sources: "capacity")'],
  );
  assert.deepEqual(droppedQualifiers(body("It can train up to 10,000 learners and nearly 500 joined."), evidence), []);
  assert.deepEqual(droppedQualifiers(body("البرنامج درّب 10,000 متعلم"), [source("بقدرة تصل إلى ١٠٠٠٠ متعلم")]), [
    '10000 (sources: "قدرة")',
  ]);
});

test("an online programme described without saying so is flagged", () => {
  const evidence = [source("The academy will offer young people online training sessions across the region.")];
  assert.deepEqual(droppedFormat(body("Young people in Dubai will join the academy's sessions."), evidence), [
    "online training",
  ]);
  assert.deepEqual(droppedFormat(body("The sessions are held online for young people."), evidence), []);
  assert.deepEqual(droppedFormat(body("Sessions run in Dubai."), [source("Remote areas and virtual reality.")]), []);
});

test("vehicle technology and digital platforms do not imply a remote event", () => {
  const evidence = [
    source(
      "The hybrid programme adds a hybrid SUV. Details appeared on a digital platform and a livestream camera captured the car.",
    ),
    source("أطلقت الشركة منصة رقمية للخدمات."),
  ];
  assert.deepEqual(droppedFormat(body("The manufacturer unveiled its latest vehicle."), evidence), []);
  assert.deepEqual(droppedFormat(body("The conference runs in May."), [source("A hybrid conference runs in May.")]), [
    "hybrid conference",
  ]);
  assert.deepEqual(droppedFormat(body("The presentation was recorded."), [source("Watch the webinar.")]), ["webinar"]);
  assert.deepEqual(droppedFormat(body("نُقلت الجلسة في بث مباشر."), [source("The session was livestreamed.")]), []);
});

test("English and Arabic qualifier paraphrases preserve a bound without qualifying a different figure", () => {
  const evidence = [
    source(
      "More than 1,000 applicants joined, and the baseline is expected to grow from 57 to 140. The striker scored 10 goals in 20 appearances. The store sells a 6.75-quart oven.",
    ),
  ];
  assert.deepEqual(
    droppedQualifiers(
      body(
        "The number of applicants exceeded 1,000. The current baseline is 57. The striker scored 10 times in 20 appearances.",
      ),
      evidence,
    ),
    [],
  );
  assert.deepEqual(droppedQualifiers(body("تجاوز عدد المتقدمين 1,000"), evidence), []);
  assert.deepEqual(droppedQualifiers(body("The current figure is 140."), evidence), ['140 (sources: "expected")']);
  assert.deepEqual(droppedQualifiers(body("The fund backed 1,000 applicants."), evidence), [
    '1000 (sources: "more than")',
  ]);
  assert.deepEqual(
    droppedQualifiers(body("A 6.75-quart oven is on sale."), [source("The oven has a 6.75-quart capacity.")]),
    [],
  );
});

test("source titles and country abbreviations support names and model numbers", () => {
  const evidence = [
    {
      ...source("The U.S. announcement covered new routes."),
      title: "Boeing 787 expansion",
      publisher: "Aviation Weekly",
    },
  ];
  assert.deepEqual(
    unknownNames(
      body(
        "The Boeing aircraft will serve the United States, according to Aviation Weekly. It will also visit Saudi Arabia.",
      ),
      evidence,
      "en",
    ),
    ["Saudi", "Arabia"],
  );
  assert.deepEqual(unsourcedFigures(body("Boeing 787 flights will serve 21 cities."), evidence), ["21"]);
  assert.deepEqual(
    unsourcedFigures(body("Meet at 12:00 PM in 10th of Ramadan City. There are 10 rooms."), [
      source("تبدأ الجلسة في تمام الساعة 12 ظهرًا بمدينة العاشر من رمضان."),
    ]),
    ["10"],
  );
});

test("source-relative months and dates beside model numbers are read in context", () => {
  const evidence = [
    {
      ...source("The MD-11 was still in service on 30 September 2026 and returned late last month."),
      published_at: "2026-12-07T10:00:00Z",
    },
  ];
  assert.deepEqual(unsourcedDates(body("ظل طراز إم دي-11 حتى 30 سبتمبر 2026 وعاد في نوفمبر 2026."), evidence), []);
  assert.deepEqual(unsourcedDates(body("The fleet left in November 2025."), evidence), ["November 2025"]);
});

test("reported participation and collaborations support equivalent actions", () => {
  const evidence = [source("Participants discussed the collaboration. افتتح المتحف المعرض")];
  assert.deepEqual(
    addedActions(
      body("The museum launched the exhibition. Attendees discussed the partnership during the opening three weeks."),
      evidence,
    ),
    [],
  );
  assert.deepEqual(
    addedActions(body("The team launched the app after opening Settings. The guide lists signs of trouble."), [
      source("The Settings menu lists privacy options."),
    ]),
    ["launched"],
  );
});

test("standard equipment does not imply a record, but unsupported records still warn", () => {
  assert.deepEqual(addedSuperlatives(body("تأتي السيارة بتجهيزات قياسية، واستشار السائق شقيقه الأكبر."), []), []);
  const record = body("حطم العداء الرقم القياسي للمسار.");
  assert.deepEqual(addedSuperlatives(record, [source("The runner set a course record.")]), []);
  assert.deepEqual(addedSuperlatives(record, [source("The runner won the race.")]), ["القياسي"]);
  assert.deepEqual(aiLeftovers(body("According to the research, the figure rose.")), []);
});

test("outcomes, roles and presence no source states are flagged", () => {
  const evidence = [
    source("The delegation discussed tangible investment opportunities and was briefed on the hospital."),
  ];
  const article = body("The delegation signed deals, toured the hospital and launched direct investment projects.");
  assert.deepEqual(addedActions(article, evidence), ["signed", "deals", "toured", "launched"]);
  const signed = [source("Both sides signed a memorandum and toured the projects they launched.")];
  assert.deepEqual(addedActions(body("They signed an MoU, toured projects and launched a fund."), signed), []);
});

test("deals are supported by the transactions a source reports (PM review 14 Nov)", () => {
  const evidence = [source("Real estate transactions reached AED171.26 billion through 38,483 transactions.")];
  assert.deepEqual(addedActions(body("Sharjah recorded AED46.8 billion in deals."), evidence), []);
});

test("a cause or link between facts that no source states is flagged (PM review 14 Nov)", () => {
  const evidence = [
    source("Transactions rose 76 percent. Separately, 104 projects were completed, supported by Dubai Holding."),
  ];
  const article = body(
    "Transactions rose 76 percent, supported by new project completions. Orders were driven by data centres. Training was supported by Sharjah Islamic Bank.",
  );
  assert.deepEqual(addedCausalLinks(article, evidence), ["supported by", "driven by"]);
  assert.deepEqual(
    addedCausalLinks(body("Orders rose, driven by data centres."), [source("Demand was driven by data centres.")]),
    [],
  );
  assert.deepEqual(addedCausalLinks(body("Sales rose due to demand."), [source("ارتفعت المبيعات بسبب الطلب")]), []);
});

test("a source word with the same meaning supports an action, and is not flagged itself", () => {
  const evidence = [source("TA'ZIZ reached financial close, and the venue helps leaders forge partnerships.")];
  const article = body("TA'ZIZ completed the financial close, and the venue helps leaders establish partnerships.");
  assert.deepEqual(addedActions(article, evidence), []);
  assert.deepEqual(
    addedActions(body("Visitors reached 5 million and the project completed."), [source("Visitors rose.")]),
    ["completed"],
  );
});

test("Arabic source wording supports an English draft's actions and claims of scale (PM review 12 Nov)", () => {
  const evidence = [source("واتفق المفاوضون على تبادل الأسرى، وقال الوزير إن القطاع من أكثر القطاعات نموا.")];
  const article = body("Negotiators agreed on a prisoner exchange; the sector is one of the most dynamic.");
  assert.deepEqual(addedActions(article, evidence), []);
  assert.deepEqual(addedSuperlatives(article, evidence), []);
  assert.deepEqual(addedActions(body("They signed a deal."), evidence), ["signed", "deal"]);
  assert.deepEqual(addedSuperlatives(body("It is the largest sector."), evidence), ["largest"]);
});

test("a qualifier belongs to the nearest figure, not every figure in the clause", () => {
  const evidence = [source("More than 1,300 exhibitors from over 50 countries across 11 sections.")];
  const exact = body("More than 1,300 exhibitors from over 50 countries take part across 11 sections.");
  assert.deepEqual(droppedQualifiers(exact, evidence), []);
  assert.deepEqual(droppedQualifiers(body("1,300 exhibitors from 50 countries attend."), evidence), [
    '1300 (sources: "more than")',
    '50 (sources: "over")',
  ]);
});

test("a currency code written against a figure is not a name and does not hide the figure", () => {
  const evidence = [source("The winner received AED80,000, and TA'ZIZ closed on AED5.1 billion.")];
  const article = body("The winner received AED 80,000, and TA'ZIZ closed on AED 5.1 billion, with AED 90,000 more.");
  assert.deepEqual(textWarnings(article, evidence, { language: "en" }), [
    "Figures not found in the sources (check each one): 90000",
  ]);
});

test("dates no source gives are flagged; ranges in the sources cover every day in them", () => {
  const evidence = [
    {
      ...source("Dubai Future Finance Week runs from 10 to 12 November, with the summit on Nov. 11."),
      published_at: "2026-11-04T08:00:00Z",
    },
  ];
  const article = body("The week runs 10-12 November and the summit on 11 November was announced on 4 November.");
  assert.deepEqual(unsourcedDates(article, evidence), []);
  assert.deepEqual(
    unsourcedDates(body("The summit runs from 9 to 12 November, and from November 11 to 13."), evidence),
    ["9 to 12 November", "November 11 to 13"],
  );
  assert.deepEqual(unsourcedDates(body("تنطلق القمة في 9 نوفمبر"), evidence), ["9 نوفمبر"]);
});

test("wording meant for us, not readers, is flagged", () => {
  const article = body("According to the provided sources, [company name] will invest XX million. The deal is TBD.");
  assert.deepEqual(aiLeftovers(article), ["the provided sources", "[company name]", "XX", "TBD"]);
  assert.deepEqual(aiLeftovers(body("Data from the Abu Dhabi port [ADNOC] was released in Q3.")), []);
});

test("expired application instructions are flagged even when a source quotes the deadline", () => {
  const july = new Date("2026-07-01T16:00:00Z");
  const expired = "Applicants must register their submissions online by 26th January 2025.";
  const warning = (text) =>
    textWarnings(body(text), [source(text)], { today: july }).find((w) => w.startsWith("Application deadline"));
  assert.match(warning(expired), /26th January 2025$/);
  assert.match(warning("Applications close on January 26, 2025."), /January 26, 2025$/);
  assert.match(warning("آخر موعد للتقديم هو ٢٦ يناير ٢٠٢٥."), /26 يناير 2025$/);
  assert.equal(warning("Applicants had to register by 26th January 2025."), undefined);
  assert.equal(warning("Applications close on 1 July 2026."), undefined);
  assert.equal(warning("Applications close on 2 July 2026."), undefined);
  assert.equal(warning("Applications close on 30 February 2025."), undefined);
});

test("text warnings are short, titled and include the SEO fields", () => {
  const evidence = [source("Trade grew to AED 10 billion in 2025, officials said on Monday in Dubai.")];
  const article = {
    ...body("Trade grew to AED 10 billion in 2025, officials said in Dubai."),
    seo_title: "Trade hits 12",
  };
  assert.deepEqual(textWarnings(article, evidence, { language: "en" }), [
    "Figures not found in the sources (check each one): 12",
  ]);
});

test("long evidence is cut to fit the prompt: short pages stay whole, long ones share the rest", () => {
  const pages = [5, 50, 100].map((length) => source("x".repeat(length)));
  assert.deepEqual(
    fitEvidence(pages, 95).map((page) => page.text.length),
    [5, 45, 45],
  );
  assert.equal(fitEvidence(pages, 1000)[2], pages[2]);
});

test("over-long AI notes are cut instead of failing the job, and slugs are made URL-safe", () => {
  const long = "x".repeat(900);
  const verification = verificationSchema.parse({
    passed: true,
    sensitive: false,
    issues: [long],
    checked_claims: [1, 2, 3].map(() => ({ claim: long, supported: true })),
  });
  assert.equal(verification.issues[0].length, 600);
  assert.equal(verification.checked_claims[0].claim.length, 700);
  const claim = {
    claim: long,
    source_urls: ["https://a.example.test/"],
    evidence: [{ url: "https://a.example.test/", quote: long }],
  };
  const research = researchSchema.parse({
    angle: long,
    claims: [claim, claim, claim],
    primary_source_url: null,
    sensitive: false,
    needs_corroboration: false,
    unresolved: [long],
  });
  assert.equal(research.claims[0].evidence[0].quote.length, 500);
  assert.equal(draftSchema.shape.slug.parse("الإمارات"), "الإمارات");
});

test("the article with most text is read, not a teaser card, and asides are dropped", async () => {
  const story = "The port authority signed a new agreement covering seven terminals and three new berths. ".repeat(6);
  const html = `<html><article><a>Related: other story</a></article><article>${story}<aside>Read more: an unrelated record deal</aside></article></html>`;
  const page = await collectEvidence("https://outlet.example.test/story", [], {
    requestImpl: async (url) =>
      url.pathname === "/robots.txt"
        ? { status: 404, headers: {}, body: "" }
        : { status: 200, headers: { "content-type": "text/html" }, body: html },
  });
  assert.ok(page.text.startsWith("The port authority"));
  assert.ok(!page.text.includes("unrelated"));
});

test("full official names, other spellings and currency against figures are not unknown names (PM review 17 Nov)", () => {
  const evidence = [source("The OECD said the Organization will report again. Tickets cost AED 240.")];
  const article = body(
    "The report by the Organisation for Economic Co-operation and Development follows. Tickets cost AED240, and Garmin joined.",
  );
  assert.deepEqual(unknownNames(article, evidence, "en"), ["Garmin"]);
});

test('"over" a period is not "more than" (PM review 17 Nov)', () => {
  const evidence = [source("Construction costs rose 32.9% over the past five years and 13.2% over 2025.")];
  assert.deepEqual(droppedQualifiers(body("Costs rose 32.9% since 2020 and 13.2% in 2025."), evidence), []);
  const bounded = [source("The fund backed over 500 projects.")];
  assert.deepEqual(droppedQualifiers(body("The fund backed 500 projects."), bounded), ['500 (sources: "over")']);
});

test("a proposed figure written as a result is flagged (PM review 17 Nov)", () => {
  const evidence = [source("The proposed platform would serve 2,500 students.")];
  assert.deepEqual(droppedQualifiers(body("The platform serves 2,500 students."), evidence), [
    '2500 (sources: "proposed")',
  ]);
});

test("launches and awards supported by other source wording are not flagged (PM review 17 Nov)", () => {
  const evidence = [source("The authority will start new projects. Winners were honoured by the Future Council.")];
  assert.deepEqual(
    addedActions(body("The authority will launch new projects; the council awarded winners."), evidence),
    [],
  );
  const arabic = [source("طرح مشروعات جديدة وتكريم الفائزين")];
  assert.deepEqual(addedActions(body("It will launch projects and awarded the winners."), arabic), []);
});

test("figures inside source words and after Arabic prefixes count as sourced (PM review 19 Nov)", () => {
  assert.deepEqual(
    unsourcedFigures(body("أطلقت هوب 71 برنامجاً جديداً."), [source("Hub71 launched a programme.")]),
    [],
  );
  assert.deepEqual(
    unsourcedFigures(body("Italy would make up 26% of rental income."), [
      source("بواقع 55% في فرنسا، و26% في إيطاليا"),
    ]),
    [],
  );
  assert.deepEqual(unsourcedFigures(body("Rents rose 26%."), [source("Rents rose sharply.")]), ["26"]);
});

test("a period as the thousands separator in a source counts (PM review 2 Dec)", () => {
  const european = [source("Thailand welcomed 97.655 visitors from the Balkans.")];
  assert.deepEqual(unsourcedFigures(body("Thailand welcomed 97,655 visitors."), european), []);
  assert.deepEqual(unsourcedFigures(body("استقبلت تايلاند 97655 زائراً."), european), []);
  assert.deepEqual(unsourcedFigures(body("Shares rose 97.655%."), european), []);
});

test("a translated name in quotation marks is not checked against sources in another script (PM review 19 Nov)", () => {
  const english = source("Dubai Customs launched the Dubai Customs AI Strategy 2030 this week.");
  assert.deepEqual(
    unsourcedQuotes(body("أطلقت جمارك دبي «استراتيجية جمارك دبي للذكاء الاصطناعي 2030» هذا الأسبوع."), [english]),
    [],
  );
  assert.equal(
    unsourcedQuotes(body('It launched the "Dubai Customs Smart Plan 2040" this week.'), [english]).length,
    1,
  );
});

test("French source dates are read (PM review 19 Nov)", () => {
  const french = source("Le portefeuille est valorisé à 6,8 milliards d'euros au 30 juin 2026.");
  assert.deepEqual(unsourcedDates(body("Its value stood at €6.8 billion on 30 June 2026."), [french]), []);
  assert.deepEqual(unsourcedDates(body("Its value stood at €6.8 billion on 30 July 2026."), [french]), [
    "30 July",
    "July 2026",
  ]);
});

test("a year or day the sources do not give with the month is flagged (PM review 23 Nov)", () => {
  const evidence = [
    {
      ...source("Contentful introduced Palmata in June. Adsroid, November 20, 2026."),
      published_at: "2026-11-20T20:20:00Z",
    },
  ];
  assert.deepEqual(unsourcedDates(body("Contentful introduced Palmata in June 2026."), evidence), ["June 2026"]);
  assert.deepEqual(unsourcedDates(body("Contentful introduced Palmata in June."), evidence), []);
  assert.deepEqual(unsourcedDates(body("The guide was published in November 2026."), evidence), []);
  const undated = [{ ...source("Flights start in March."), published_at: "2026-11-23T10:00:00Z" }];
  assert.deepEqual(unsourcedDates(body("The first flight left on 23 November 2026."), undated), []);
  assert.deepEqual(unsourcedDates(body("Flights start in March 2027."), undated), ["March 2027"]);
  const arabic = [source("وزيرة الإسكان تتابع المشروعات السبت 21 نوفمبر 2026 | 12:21 مساءً")];
  assert.deepEqual(unsourcedDates(body("تابعت الوزيرة المشروعات في نوفمبر 2026"), arabic), []);
  assert.deepEqual(unsourcedDates(body("تابعت الوزيرة المشروعات في أكتوبر 2026"), arabic), ["أكتوبر 2026"]);
});

test("each qualifier is matched to the figure it belongs to (PM review 23 Nov)", () => {
  const basins = [
    source("لخدمة المنطقة الممتدة حتى الحوض (49)، مع التغذية للمناطق من الحوض (6) حتى الحوض (16) ومن 20 حتى 30."),
  ];
  const english = body("It will serve the area extending to Basin 49 and feed Basins 6 to 16 and 20 to 30.");
  assert.deepEqual(droppedQualifiers(english, basins), []);
  assert.deepEqual(droppedQualifiers(body("درّب البرنامج 500 متدرب"), [source("يدرب البرنامج حتى 500 متدرب")]), [
    '500 (sources: "حتى")',
  ]);
  const shortlist = [source("The final 100 representing more than 75 universities.")];
  assert.deepEqual(droppedQualifiers(body("The 100 finalists came from 75 universities."), shortlist), [
    '75 (sources: "more than")',
  ]);
  const twoMentions = [
    source("Winners came from a shortlist of 100 projects."),
    source("More than 100 public and private sector entities will take part."),
  ];
  assert.deepEqual(droppedQualifiers(body("Winners came from a shortlist of 100 projects."), twoMentions), []);
});

test("a figure written with a scale word matches the source's digits, and the reverse (PM review 22 Nov)", () => {
  const evidence = [source("Capacity will reach 650,000 TEU and 2.3 million visitors.")];
  const article = body("طاقة تصل إلى 650 ألف حاوية و2300000 زائر، و0.65 مليون حاوية.");
  assert.deepEqual(unsourcedFigures(article, evidence), []);
  assert.deepEqual(unsourcedFigures(body("طاقة تصل إلى 700 ألف حاوية."), evidence), ["700"]);
});

test("an opening cycle is the first one, not an action (PM review 22 Nov)", () => {
  const evidence = [source("The programme drew 70 applications in its first cycle.")];
  assert.deepEqual(addedActions(body("It drew 70 applications in its opening cycle."), evidence), []);
  assert.deepEqual(addedActions(body("The minister is opening the centre."), evidence), ["opening"]);
});

test("health websites get warnings for certainty, medical review and dosing claims", () => {
  const evidence = [
    { url: "https://who.int/a", text: "The trial found the vaccine was safe in adults. It is clinically proven." },
  ];
  const english = {
    title: "New treatment is scientifically proven and completely safe",
    body: "Medically reviewed by a doctor. Stop taking your medication and take 20 mg twice a day. It is clinically proven. There is no guarantee it works.",
  };
  const warnings = textWarnings(english, evidence, { language: "en", kind: "health" });
  assert.ok(
    warnings.some(
      (w) =>
        w.startsWith("Health claims of certainty or safety") &&
        w.includes("scientifically proven") &&
        w.includes("completely safe"),
    ),
  );
  assert.ok(
    !warnings.some((w) => w.startsWith("Health claims") && w.includes("clinically proven")),
    "a source says it",
  );
  assert.ok(!warnings.some((w) => /guarantee/.test(w)), "'no guarantee' is not a promise");
  assert.ok(warnings.some((w) => w.startsWith("Medical review claimed") && w.includes("Medically reviewed")));
  assert.ok(
    warnings.some(
      (w) =>
        w.startsWith("Medicine or dose instructions") &&
        w.includes("Stop taking your medication") &&
        w.includes("20 mg twice"),
    ),
  );

  const arabic = {
    title: "علاج نهائي آمن تمامًا",
    body: "يتناول مضمون المقال نتائج الدراسة. المقال مراجع طبيًا. توقف عن الدواء وتناول 500 ملغ يوميًا.",
  };
  const arWarnings = textWarnings(arabic, evidence, { language: "ar", kind: "health" });
  assert.ok(
    arWarnings.some(
      (w) =>
        w.startsWith("Health claims") && w.includes("علاج نهائي") && w.includes("آمن تمامًا") && !w.includes("مضمون"),
    ),
  );
  assert.ok(arWarnings.some((w) => w.startsWith("Medical review claimed")));
  assert.ok(
    arWarnings.some(
      (w) =>
        w.startsWith("Medicine or dose instructions") && w.includes("توقف عن الدواء") && w.includes("500 ملغ يوميًا"),
    ),
  );

  assert.equal(
    textWarnings(english, evidence, { language: "en" }).some((w) => /^(Health|Medical|Medicine)/.test(w)),
    false,
  );
});

test("figures a source writes in words are found (PM review 27 Nov)", () => {
  const evidence = [source("It ran twenty in-depth interviews and forty-five surveys; 11 ألفًا و712 مواطنًا تقدموا.")];
  assert.deepEqual(
    unsourcedFigures(body("It ran 20 interviews and 45 surveys, with 11,712 applicants."), evidence),
    [],
  );
  assert.deepEqual(unsourcedFigures(body("It ran 21 interviews and 11,713 applied."), evidence), ["21", "11713"]);
});

test("a qualifier further along the clause or written as يصل إلى is kept (PM review 27 Nov)", () => {
  const healthcare = [source("While 70% expect better outcomes in healthcare.")];
  assert.deepEqual(
    droppedQualifiers(body("In addition, 70 percent of UAE respondents expect better results."), healthcare),
    [],
  );
  const sale = [source("Members can save up to 45% with up to $150 in credits.")];
  assert.deepEqual(droppedQualifiers(body("توفيراً يصل إلى 45%، ورصيد يصل إلى 150 دولاراً"), sale), []);
  assert.deepEqual(droppedQualifiers(body("توفيراً 45%"), sale), ['45 (sources: "up to")']);
});
