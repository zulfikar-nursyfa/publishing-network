import { test } from "node:test";
import assert from "node:assert/strict";
import { importRecipients } from "@/lib/email/import";
import { campaignValues, formatRecipients, messageFor, readRecipients } from "@/lib/email/message";
import { newYearDraft } from "@/lib/email/greeting";
import { sendDueEmails } from "@/lib/email/send";
import { GET } from "@/app/api/cron/emails/route";

const now = new Date("2026-12-25T09:12Z");
const greeting = { ...newYearDraft, recipients: "a@example.org", intent: "schedule" };

test("CSV retains Arabic names, quotes and commas, merges duplicates and rejects bad rows", () => {
  const one = { name: 'ليلى, "نور"', email: "A@example.org" };
  const imported = importRecipients(
    '\uFEFFEmail,Name,Company\r\nA@example.org,"ليلى, ""نور""",C\r\na@example.org,,D\r\n',
  );
  assert.deepEqual(imported, { people: [one], duplicates: 1 });
  assert.deepEqual(readRecipients(formatRecipients(imported.people)).people, [one]);
  assert.equal(readRecipients("a@example.org, b@example.org; A@example.org").people.length, 2);
  for (const invalid of [
    "name\nSam",
    "email\nnot-an-address",
    'email,name\nx@example.org,"X',
    "name,email\nSue,",
    'email,name\na@example.org,"a\nb"',
    'email\n"a@example.org,b@example.org"',
  ])
    assert.ok(importRecipients(invalid).error);
  assert.ok(readRecipients(Array.from({ length: 1001 }, (_, i) => `a${i}@example.org`).join(",")).error);
});

test("drafts never run, personalized messages stay private and Cairo deadlines are enforced", () => {
  const result = (fields) => campaignValues({ ...greeting, ...fields }, now);
  const { values } = result({});
  assert.equal(values.scheduled_for, "2026-12-31T06:15:00.000Z");
  assert.equal(values.expires_at, "2026-12-31T22:00:00.000Z");
  assert.equal(result({ intent: "draft", body: "", recipients: "" }).values.due_at, null);
  assert.equal(result({ intent: "now", deadline: "" }).values.due_at, now.toISOString());
  for (const bad of [
    { scheduled: "" },
    { scheduled: "2026-12-24T09:00" },
    { deadline: "2026-12-31T08:12" },
    { subject: "Subject\nHeader" },
    { recipients: "" },
    { body: "Hello {{name}}" },
    { body: " " },
    { scheduled: "2027-04-30T00:30", deadline: "" },
  ])
    assert.ok(result(bad).error);
  const named = result({ recipients: "Al $& <a@example.org>", subject: "Hi {{name}}", body: "For {{name}}" }).values;
  assert.deepEqual(messageFor({ ...named, language: null }, named.recipients[0]), {
    from: "Cosmos Creators <contact@cosmoscreators.de>",
    to: ["a@example.org"],
    subject: "Hi Al $&",
    text: "For Al $&",
  });
});

test("campaigns preserve language, escape personalized HTML and keep plain text", () => {
  const body = "أهلاً {{name}}،\r\n\r\n<b>2027</b>";
  const { values } = campaignValues(
    { ...greeting, intent: "draft", body, recipients: "Al & Sam <a@example.org>" },
    now,
  );
  assert.equal(values.language, "ar");
  const arabic = messageFor(values, values.recipients[0]);
  assert.equal(arabic.text, "أهلاً Al & Sam،\r\n\r\n<b>2027</b>");
  assert.match(arabic.html, /lang="ar" dir="rtl" style="direction:rtl;text-align:right/);
  assert.ok(arabic.html.includes("أهلاً Al &amp; Sam،<br><br>&lt;b&gt;2027&lt;/b&gt;"));
  const english = messageFor({ ...values, language: "en", body: "Hi {{name}}" }, values.recipients[0]);
  assert.match(english.html, /lang="en" dir="ltr" style="direction:ltr;text-align:left/);
  assert.equal(english.text, "Hi Al & Sam");
});

test("protected cron and immediate sends share batch progress, stable retries and cutoff", async (t) => {
  Object.assign(process.env, {
    APP_ENV: "production",
    VERCEL_ENV: "production",
    CRON_SECRET: "test-cron-secret",
    NEXT_PUBLIC_SUPABASE_URL: "https://database.example",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test",
    SUPABASE_SECRET_KEY: "test",
    CREDENTIALS_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
    RESEND_API_KEY: "test",
    CAMPAIGN_RESEND_API_KEY: "",
  });
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-31T06:15:00Z") });
  const campaign = {
    ...campaignValues(greeting, now).values,
    id: "campaign",
    accepted_count: 0,
    attempts: 0,
    recipients: Array.from({ length: 101 }, (_, i) => ({ name: "", email: `client${i}@example.org` })),
  };
  let reject = true;
  const posts = [],
    audit = [];
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    const data = JSON.parse(options.body);
    if (url.hostname === "api.resend.com") {
      assert.equal(url.pathname, "/emails/batch");
      posts.push({ messages: data, key: new Headers(options.headers).get("idempotency-key") });
      if (reject) return new Response("private@example.org", { status: 503 });
      return Response.json({ data: data.map((_, i) => ({ id: `id${i}` })) });
    }
    assert.equal(url.hostname, "database.example");
    if (url.pathname.endsWith("/claim_email_campaign")) {
      if (!campaign.due_at || Date.parse(campaign.due_at) > Date.now()) return Response.json([]);
      campaign.attempts++;
      return Response.json([{ ...campaign, lease: "active", last_error: null }]);
    }
    if (url.pathname.endsWith("/audit_log")) {
      audit.push(data);
      return new Response(null, { status: 201 });
    }
    assert.equal(url.searchParams.get("lease"), "eq.active");
    Object.assign(campaign, data);
    return Response.json([{ id: campaign.id }]);
  });
  const request = new Request("https://test.example/api/cron/emails");
  assert.equal((await GET(request)).status, 401);
  process.env.VERCEL_ENV = "preview";
  assert.ok((await sendDueEmails()).skipped);
  process.env.VERCEL_ENV = "production";
  assert.equal(posts.length, 0);
  await sendDueEmails(campaign.id);
  assert.equal(campaign.status, "scheduled");
  assert.equal(campaign.accepted_count, 0);
  assert.ok(!campaign.last_error.includes("@"));
  reject = false;
  t.mock.timers.tick(60000);
  request.headers.set("authorization", "Bearer test-cron-secret");
  assert.equal((await GET(request)).status, 200);
  assert.equal(campaign.status, "accepted");
  assert.equal(campaign.accepted_count, 101);
  assert.equal(posts.length, 3);
  assert.match(posts[0].messages[0].html, /lang="ar" dir="rtl"/);
  assert.deepEqual(posts[0], posts[1]);
  assert.notEqual(posts[1].key, posts[2].key);
  assert.deepEqual(
    posts.slice(1).flatMap((p) => p.messages.map((m) => m.to)),
    campaign.recipients.map((p) => [p.email]),
  );
  assert.ok(!JSON.stringify(audit).includes("@"));
  t.mock.timers.setTime(Date.parse("2026-12-31T22:00:00Z"));
  Object.assign(campaign, { due_at: campaign.scheduled_for, accepted_count: 0, status: "scheduled" });
  await sendDueEmails();
  assert.equal(campaign.status, "failed");
  assert.equal(posts.length, 3);
});
