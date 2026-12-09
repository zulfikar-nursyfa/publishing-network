import assert from "node:assert/strict";
import { test } from "node:test";
import { dailyDigestWindow, runDailyDigest } from "@/lib/alerts/daily";
import { runAlerts } from "@/lib/alerts/run";

test("the digest dispatches at 20:00 Cairo time across both daylight-saving changes", () => {
  assert.equal(dailyDigestWindow(new Date("2026-04-24T16:59:59Z")), null);
  assert.deepEqual(dailyDigestWindow(new Date("2026-04-24T17:00:00Z")), {
    day: "2026-04-24",
    startDay: "2026-04-23",
    from: "2026-04-23T18:00:00.000Z",
    to: "2026-04-24T17:00:00.000Z",
  });
  assert.equal(dailyDigestWindow(new Date("2026-04-24T18:00:00Z")), null);
  assert.equal(dailyDigestWindow(new Date("2026-10-30T17:00:00Z")), null);
  assert.deepEqual(dailyDigestWindow(new Date("2026-10-30T18:00:00Z")), {
    day: "2026-10-30",
    startDay: "2026-10-29",
    from: "2026-10-29T17:00:00.000Z",
    to: "2026-10-30T18:00:00.000Z",
  });
  assert.equal(dailyDigestWindow(new Date("2026-10-30T18:15:00Z"), "2026-10-30"), null);
  assert.equal(dailyDigestWindow(new Date("2026-10-30T18:15:00Z"), "2026-10-28").from, "2026-10-28T17:00:00.000Z");
});

test("operational issues are emailed together at the cutoff and a failed delivery can retry", async (t) => {
  Object.assign(process.env, {
    NEXT_PUBLIC_APP_URL: "https://publishing.example/",
    NEXT_PUBLIC_SUPABASE_URL: "https://database.example",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test",
    SUPABASE_SECRET_KEY: "test",
    CREDENTIALS_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
    RESEND_API_KEY: "test",
    ALERT_EMAIL_FROM: "alerts@example.com",
  });
  const issueTime = "2026-12-09T13:10:00.000Z";
  const sites = [
    { id: "alpha", name: "Alpha", timezone: "Africa/Cairo", monthly_ai_budget_usd: 100 },
    { id: "beta", name: "Beta", timezone: "UTC" },
  ];
  const slot = {
    website_id: "alpha",
    slot_at: "2026-12-09T13:00:00Z",
    updated_at: issueTime,
  };
  const issues = {
    publish_slots: [
      { ...slot, id: "slot1", status: "skipped", note: "No approved article" },
      { ...slot, id: "slot2", status: "failed", note: "WordPress timed out" },
    ],
    job_list: [
      {
        id: "job1",
        website_id: "alpha",
        story_title: "A story",
        step: "verify",
        last_error: "Evidence check",
        updated_at: issueTime,
      },
      { id: "job2", website_id: "muted", story_title: "Muted story", step: "draft", updated_at: issueTime },
    ],
    publications: [
      {
        id: "pub1",
        website_id: "beta",
        article_id: "article1",
        attempt_count: 2,
        max_attempts: 5,
        updated_at: issueTime,
      },
    ],
  };
  const settings = {
    alert_emails: ["alerts@example.com"],
    monthly_ai_budget_usd: null,
    daily_alerts_checked_through: null,
  };
  const mail = [];
  const history = [];
  let rejectEmail = true;
  let empty = false;
  const fetchMock = t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.hostname === "api.resend.com") {
      mail.push({ ...JSON.parse(options.body), key: new Headers(options.headers).get("idempotency-key") });
      return rejectEmail ? new Response("Try again", { status: 503 }) : Response.json({ id: "sent" });
    }
    assert.equal(url.hostname, "database.example");
    const table = url.pathname.split("/").at(-1);
    if (table === "network_settings") {
      if (options.method === "PATCH") {
        Object.assign(settings, JSON.parse(options.body));
        return new Response(null, { status: 204 });
      }
      return Response.json(settings);
    }
    if (table === "alerts") {
      history.push(...JSON.parse(options.body));
      return new Response(null, { status: 201 });
    }
    if (table === "websites") {
      assert.equal(url.searchParams.get("archived_at"), "is.null");
      assert.equal(url.searchParams.get("alerts_muted"), "eq.false");
      return Response.json(sites);
    }
    if (table === "website_ai_spend") return Response.json([]);
    assert.ok(table in issues, `unexpected table ${table}`);
    if (empty) return Response.json([]);
    assert.deepEqual(url.searchParams.getAll("updated_at"), [
      "gte.2026-12-08T18:00:00.000Z",
      "lt.2026-12-09T18:00:00.000Z",
    ]);
    return Response.json(issues[table]);
  });

  assert.deepEqual(await runAlerts(), { sent: 0 });
  assert.equal(fetchMock.mock.callCount(), 4);
  assert.deepEqual(mail, []);
  assert.equal((await runDailyDigest(new Date("2026-12-09T17:00:00Z"))).skipped, "Outside the Cairo digest hour");
  await assert.rejects(runDailyDigest(new Date("2026-12-09T18:00:00Z")), /503/);
  assert.equal(settings.daily_alerts_checked_through, null);
  assert.deepEqual(history, []);

  rejectEmail = false;
  assert.deepEqual(await runDailyDigest(new Date("2026-12-09T18:15:00Z")), { sent: 1, websites: 2 });
  assert.deepEqual(mail[0], mail[1]);
  assert.equal(mail[1].key, "daily-issues/publishing.example/2026-12-09");
  assert.deepEqual(mail[1].to, settings.alert_emails);
  assert.match(mail[1].text, /Alpha\n- Publishing slot skipped at 9 Dec 2026, 15:00 \(Africa\/Cairo\)/);
  assert.match(mail[1].text, /publishing\.example\/websites\/alpha\?section=schedule.*#slot-slot1/);
  assert.match(mail[1].text, /Publishing slot failed/);
  assert.match(
    mail[1].text,
    /Draft job failed for “A story” at the verify step\. Evidence check\n  https:\/\/publishing\.example\/jobs\/job1/,
  );
  assert.match(
    mail[1].text,
    /Beta\n- WordPress publishing failed 2 of 5 attempts\.\n  https:\/\/publishing\.example\/articles\/article1/,
  );
  assert.doesNotMatch(mail[1].text, /Muted story/);
  assert.deepEqual(
    history.map(({ kind }) => kind),
    ["slot", "slot", "job", "publication"],
  );
  assert.equal(settings.daily_alerts_checked_through, "2026-12-09");
  assert.equal((await runDailyDigest(new Date("2026-12-09T18:30:00Z"))).skipped, "Today's digest already checked");

  empty = true;
  assert.deepEqual(await runDailyDigest(new Date("2026-12-10T18:00:00Z")), { sent: 0, websites: 0 });
  assert.equal(mail.length, 2);
  assert.equal(settings.daily_alerts_checked_through, "2026-12-10");
});
