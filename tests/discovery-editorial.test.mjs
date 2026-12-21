import test from "node:test";
import assert from "node:assert/strict";
import { fixture, run, photo, plan, verdict } from "./discovery-fixture.mjs";
import { eligible } from "@/lib/images/editor";
import { pagePhotos } from "@/lib/images/extract";
import { fileIdentity } from "@/lib/storage/article-images";

// Model verdicts and captions are fixtures. Exercise actual preparation, multilingual
// evidence checks, editorial vetoes, retry and persistence without claiming model accuracy.
const scenarios = [
  ["Mycapssa", "Clinical monitoring at follow-up", "branded packaging", "graphics"],
  ["Kindosys", "متابعة العلاج مع الطبيب", "unsupported injection route", "sensitive"],
  ["Facelift", "زيارة متابعة للجراحة", "before-and-after claim", "sensitive"],
  ["David Kallery", "David Kallery at a meeting", "unverified headshot", "authenticity"],
  ["Jaime Zeluck-Hindlin", "Jaime Zeluck-Hindlin at the venue", "obstructed face", "framing"],
  ["Budapest hotel", "Exterior of the specific Budapest property", "different property", "authenticity"],
  ["Line of Duty", "Line of Duty production still on location", "promotional title card", "graphics"],
  ["Line of Duty", "مشهد آخر من مسلسل لاين أوف ديوتي", "same production poster", "graphics"],
  ["Metro", "Unbranded Metro gameplay still", "fan art", "authenticity"],
  ["Pio Esposito", "Pio Esposito playing for his club", "ambiguous group", "authenticity"],
  ["Pio Esposito", "بيو إسبوزيتو في الملعب", "national team kit", "authenticity"],
  ["Dion Dublin", "Dion Dublin at a studio", "fake press conference", "authenticity"],
  ["Dion Dublin", "ديون دبلن في الملعب", "unattributed picture", "authenticity"],
  ["Yassir Zabiri", "Yassir Zabiri in a club match", "wrong team", "authenticity"],
  ["Yassir Zabiri", "ياسر الزبيري بقميص راسينغ سانتاندير", "wrong team", "authenticity", "Racing Santander"],
  ["Vinícius Júnior", "Vinícius Júnior playing for his club", "national kit", "authenticity"],
  ["Vinícius Júnior", "فينيسيوس جونيور في مباراة النادي", "old kit", "authenticity"],
  ["Water glass", "Glass of water with complete rim and base", "clipped rim", "framing"],
  ["Hailey Bieber", "Hailey Bieber in a wide portrait", "podcast promotion", "graphics"],
  ["Pelvic floor assessment", "Physiotherapist demonstrating a teaching model", "intimate examination", "sensitive"],
];
test("twenty editorial scenarios select distinct files and keep the approved Arabic Metro comparison locked", async () => {
  const used = [],
    identities = new Set();
  for (const [i, [subject, alt, bad, issue, kit = ""]] of scenarios.entries()) {
    const { context, config } = fixture();
    context.db.tables.article_images = used;
    context.article.id = "draft" + i;
    context.article.website_id = i % 2 ? "arabic-site" : "english-site";
    context.draft.title = subject;
    context.website.language = /\p{Script=Arabic}/u.test(alt) ? "ar" : "en";
    context.story.title = subject;
    context.job.state.verification.requires_photo = issue === "authenticity";
    const caption = [subject, kit, "official caption", i].filter((v) => v !== "").join(" ");
    const html = `<figure><img src="/bad-${i}.jpg" width="1200" height="700"><figcaption>${bad}</figcaption></figure>
    <figure><img src="/thumb-${i}.jpg" data-srcset="/good-${i}.jpg 1280w"><figcaption>${caption}</figcaption></figure>`;
    context.pages[0].photos = pagePhotos(html, html, context.story.url);
    delete context.pages[0].image_url;
    const valid = await photo(1280, subject === "Jaime Zeluck-Hindlin" ? 1920 : 720, {
      r: 20 + i * 10,
      g: 45,
      b: 200 - i * 8,
    });
    const result = await run(context, {
      config,
      net: { download: async (url) => (url.includes("good-") ? valid : photo(1200, 700, "black")) },
      generate: async (req) => {
        if (!req.previews) return { ...plan, subject, teamAndKit: kit, authentic: true };
        assert.equal(req.previews.length, 2);
        assert.ok(req.prompt.includes(caption) && req.prompt.includes(bad));
        assert.match(req.prompt, /4:3/);
        return {
          choice: 2,
          assessments: [{ issue, box: [0, 0, 0, 0], support: "", alt: "" }, ...verdict(alt, caption).assessments],
        };
      },
    });
    assert.equal(result.image?.alt_text, alt, subject);
    assert.equal(result.image.caption, caption);
    assert.equal(result.rejected.length, 1);
    assert.equal(result.visual.identity, fileIdentity(valid));
    identities.add(result.visual.identity);
    used.push({
      ...result.image,
      role: "featured",
      image_identity: result.visual.identity,
      article_id: context.article.id,
      website_id: context.article.website_id,
    });
  }
  assert.equal(identities.size, scenarios.length);
  assert.equal(eligible({ title: "مترو", status: "approved", approved_at: "2026-12-01" }), false);
});
test("invented support for a photo-only story is rejected even when the screen chooses it", async () => {
  const { context, config } = fixture();
  context.job.state.verification.requires_photo = true;
  const result = await run(context, {
    config,
    net: { download: () => photo() },
    generate: async (req) =>
      req.search ? {} : req.previews ? verdict("A portrait", "invented identity") : { ...plan, conceptual: true },
  });
  assert.equal(result.image, null);
  assert.equal(result.fallback, undefined);
  assert.equal(result.rejected.length, 1);
});
