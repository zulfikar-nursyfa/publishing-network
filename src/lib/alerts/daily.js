import "server-only";
import { serverEnv } from "@/lib/env";
import { localDate, zonedTimeToUtc } from "@/lib/schedule";
import { createAdminClient } from "@/lib/supabase/admin";
import { findDailyIssues } from "./daily-issues";
import { emailConfigured, sendEmail } from "./email";

const DIGEST_TIMEZONE = "Africa/Cairo";
const cutoff = (day) => zonedTimeToUtc(day, "20:00", DIGEST_TIMEZONE);

export function dailyDigestWindow(now, lastCheckedDay) {
  const day = localDate(now, DIGEST_TIMEZONE);
  const end = cutoff(day);
  // Vercel invokes both UTC hours. Only the hour beginning at 20:00 in Cairo can send.
  if (now < end || now - end >= 3_600_000 || (lastCheckedDay && lastCheckedDay >= day)) return null;
  const yesterday = new Date(`${day}T00:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const startDay = lastCheckedDay ?? yesterday.toISOString().slice(0, 10);
  return { day, startDay, from: cutoff(startDay).toISOString(), to: end.toISOString() };
}

function dailyDigestEmail(groups, { day, startDay }, appUrl) {
  const blocks = groups.map(({ site, issues }) =>
    [site.name, ...issues.map(({ message, path }) => `- ${message}\n  ${appUrl}${path}`)].join("\n"),
  );
  return {
    subject: `Publishing Network daily issues — ${day}`,
    text: `Issues recorded from ${startDay} at 20:00 to ${day} at 20:00 (Cairo time).\n\n${blocks.join("\n\n")}\n\nYou receive this because you are an alert recipient in Network settings.`,
  };
}

export async function runDailyDigest(now = new Date()) {
  if (!dailyDigestWindow(now)) return { skipped: "Outside the Cairo digest hour" };
  if (!emailConfigured()) return { skipped: "Email is not configured" };

  const db = createAdminClient();
  const { data: settings, error } = await db
    .from("network_settings")
    .select("alert_emails, daily_alerts_checked_through")
    .single();
  if (error) throw new Error(error.message);
  if (!settings.alert_emails.length) return { skipped: "No alert recipients" };
  const window = dailyDigestWindow(now, settings.daily_alerts_checked_through);
  if (!window) return { skipped: "Today's digest already checked" };

  const groups = await findDailyIssues(db, window);
  if (groups.length) {
    const appUrl = serverEnv().NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
    // The same key protects overlapping sends and retries within the dispatch hour.
    await sendEmail({
      to: settings.alert_emails,
      ...dailyDigestEmail(groups, window, appUrl),
      idempotencyKey: `daily-issues/${new URL(appUrl).host}/${window.day}`,
    });
    const history = groups.flatMap(({ site, issues }) =>
      issues.map(({ path: _path, message, ...issue }) => ({ ...issue, message: `${site.name}: ${message}` })),
    );
    const { error: historyError } = await db
      .from("alerts")
      .upsert(history, { onConflict: "key", ignoreDuplicates: true });
    if (historyError) throw new Error(historyError.message);
  }

  // Advance only after successful delivery (or an empty check) so missed runs can catch up.
  const { error: updateError } = await db
    .from("network_settings")
    .update({ daily_alerts_checked_through: window.day })
    .eq("id", true)
    .or(`daily_alerts_checked_through.is.null,daily_alerts_checked_through.lt.${window.day}`);
  if (updateError) throw new Error(updateError.message);
  return { sent: groups.length ? 1 : 0, websites: groups.length };
}
