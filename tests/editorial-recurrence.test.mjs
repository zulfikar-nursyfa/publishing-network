import assert from "node:assert/strict";
import test from "node:test";
import { copiedPassages } from "@/lib/automation/draft-checks";
import { requestCorrection } from "@/lib/automation/drafting/editorial";
import { recheckedWarnings } from "@/lib/automation/drafting/recheck";
import {
  addedActions,
  droppedQualifiers,
  freshnessWarnings,
  textWarnings,
  unsourcedFigures,
} from "@/lib/automation/text-checks";

const page = (text) => ({ text, url: "https://news.example.org/story" });

test("recognise abbreviated model years and decades only in their own context", () => {
  const evidence = [page("The ‘95 coupe featured in popular ’70s shows.")];
  assert.deepEqual(unsourcedFigures({ body: "سيارة موديل ١٩٩٥" }, evidence), []);
  assert.deepEqual(unsourcedFigures({ body: "During the 1970s" }, evidence), []);
  assert.deepEqual(unsourcedFigures({ body: "In 1970 there were 1995 sales." }, evidence), ["1970", "1995"]);
  assert.deepEqual(unsourcedFigures({ body: "In 1995" }, [page("95 cars sold.")]), ["1995"]);
});

test("GPU identifiers, Arabic objectives and descriptive established preserve genuine warnings", () => {
  const source = [page("Concerns about RX 7900 XTX. The strategy aims to attract AED100 billion.")];
  assert.deepEqual(
    droppedQualifiers(
      { body: "بطاقة RX 7900 XTX. تسعى إلى جذب استثمارات سياحية إضافية بقيمة 100 مليار درهم." },
      source,
    ),
    [],
  );
  assert.deepEqual(droppedQualifiers({ body: "جذبت استثمارات بقيمة 100 مليار درهم" }, source), [
    '100 (sources: "aims")',
  ]);
  assert.deepEqual(droppedQualifiers({ body: "It sold 7900 cards." }, [page("It sold about 7900 cards.")]), [
    '7900 (sources: "about")',
  ]);
  const body = "An established presence, its established activities and established diagnostic protocols.";
  assert.deepEqual(addedActions({ body }, []), []);
  assert.deepEqual(addedActions({ body: "They established a foundation." }, []), ["established"]);
});

test("long names with job titles can repeat, surrounding prose still counts", () => {
  const title = "Serge de Gosson de Varennes, Paradox vice president of data, analytics and AI";
  assert.deepEqual(copiedPassages({ body: title }, [page(title)]), []);
  const text = title + " said the presentation had caused widespread concern among staff across the company.";
  assert.ok(copiedPassages({ body: text }, [page(text)]).length);
});

test("the one correction pass addresses unsupported regional and ranking claims even when AI passes", () => {
  const draft = {
    body: "The state rules do not affect the Gulf labour market. Protein is among the most visible trends.",
  };
  const warnings = textWarnings(draft, [page("The state rules apply in Michigan. Protein is a trend.")], {
    language: "en",
  });
  const state = { draft, warnings };
  assert.ok(requestCorrection(state, []));
  assert.match(state.correction, /Gulf/);
  assert.match(state.correction, /among the most/);
  assert.equal(requestCorrection({ ...state, draft, warnings }, []), false);
});

test("safety checks cover summaries, translated dosages and unsafe internal roast temperatures", () => {
  const draft = {
    excerpt: "بدائل منزلية دون زيادة مستويات الغلوكوز",
    meta_description: "Drinks without raising blood sugar",
    body: "يبدأ العلاج بجرعة ٤٠ ملغ يومياً",
  };
  const warnings = textWarnings(draft, [page("Low calorie beverages")], { kind: "health" });
  assert.match(warnings.join("\n"), /Blood glucose.*الغلوكوز.*without raising blood sugar/);
  assert.match(warnings.join("\n"), /Medicine or dose instructions.*40 ملغ/);
  const roast = (body) =>
    textWarnings({ title: "Standing rib roast", body }, [page(body)]).filter((w) => w.startsWith("Food safety"));
  assert.match(
    roast("Set the oven to 450°F. The target internal temperature is 130°F for medium-rare or 145°F for medium.")[0],
    /130°F/,
  );
  assert.deepEqual(roast("Cook to an internal temperature of 145°F. Rest at least three minutes."), []);
  assert.match(roast("Cook to an internal temperature of 145°F.")[0], /rest time/);
  assert.deepEqual(roast("Set oven temperature to 130°C."), []);
  assert.deepEqual(recheckedWarnings(warnings, [], { hasCategory: true, hasImage: true }), []);
});

test("an incidental film year needs title-specific independent evidence", () => {
  const body = "Born in New York City in 1939. His films included Defending Your Life in 1992.";
  const first = page("His films included 1992’s Defending Your Life.");
  const warning = (sources) => textWarnings({ body }, sources).find((w) => w.startsWith("Film release"));
  assert.match(warning([first, page("Sister Act (1992)")]), /Defending Your Life \(1992\)$/);
  assert.doesNotMatch(warning([first]), /New York/);
  assert.ok(warning([first, { ...first, url: "https://news.example.org/other" }]));
  assert.equal(warning([{ ...first, primary: true }]), undefined);
  assert.equal(
    warning([first, { url: "https://catalog.example.net/review", text: "Defending Your Life (1992)" }]),
    undefined,
  );
});

test("previews age in English and Arabic without turning a past report into a future event", () => {
  const today = new Date("2026-12-21T00:00:00Z");
  const check = (body) => freshnessWarnings({ body, created_at: "2026-12-18T10:00:00Z" }, today);
  assert.match(check("اللقاء المرتقب أمام يوفنتوس والمقرر إقامته يوم السبت ١٩ ديسمبر")[0], /19 ديسمبر/);
  assert.match(check("The match will take place on December 19, 2026.")[0], /December 19, 2026/);
  assert.deepEqual(check("The match was scheduled for December 19, 2026."), []);
  assert.deepEqual(check("They will play on 21 December. They will meet on 2 January."), []);
  assert.deepEqual(check("They will meet again. The last match was on 18 December."), []);
  assert.deepEqual(check("The meeting will take place on 19-22 December 2026."), []);
  assert.match(check("Applications close on Dec. 19, 2026.")[0], /Dec. 19, 2026/);
});
