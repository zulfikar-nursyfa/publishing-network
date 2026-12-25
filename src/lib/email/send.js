import "server-only";
import { postEmail } from "@/lib/alerts/email";
import { recordAudit } from "@/lib/audit";
import { serverEnv } from "@/lib/env";
import { createAdminClient } from "@/lib/supabase/admin";
import { messageFor } from "./message";

export function campaignKey() {
  const env = serverEnv();
  if (env.APP_ENV !== "production" || process.env.VERCEL_ENV !== "production") return null;
  return env.CAMPAIGN_RESEND_API_KEY || env.RESEND_API_KEY;
}

async function deliverBatch(campaign, key) {
  const { id, accepted_count: offset, recipients, attempts } = campaign;
  const now = Date.now();
  const expires = Date.parse(campaign.expires_at);
  if (campaign.last_error || now >= expires || attempts > 3)
    return {
      status: "failed",
      last_error:
        campaign.last_error || (now >= expires ? "The sending window closed." : "Retry limit reached. Check Resend."),
    };

  const messages = recipients.slice(offset, offset + 100).map((person) => messageFor(campaign, person));
  try {
    await postEmail(messages, key, `campaign/${id}/${offset}`);
  } catch (error) {
    const retry = Date.now() + attempts * 60000;
    const last_error = /^Resend rejected the batch \(\d{3}\)$/.test(error.message)
      ? error.message
      : "Resend did not confirm the batch.";
    if (attempts >= 3 || retry >= expires) return { status: "failed", last_error };
    return { status: "scheduled", due_at: new Date(retry).toISOString(), last_error };
  }
  const accepted_count = offset + messages.length;
  const done = accepted_count === recipients.length;
  return {
    accepted_count,
    attempts: 0,
    status: done ? "accepted" : "scheduled",
    due_at: done ? null : new Date().toISOString(),
  };
}

export async function sendDueEmails(target = null) {
  const key = campaignKey();
  if (!key) return { skipped: "Campaign sending is not configured" };
  const db = createAdminClient();
  const stopAt = Date.now() + 35000;
  let processed = 0;
  while (processed < 10 && Date.now() < stopAt) {
    const { data: campaign, error } = await db.rpc("claim_email_campaign", { target }).maybeSingle();
    if (error) throw new Error("Could not claim email campaign");
    if (!campaign) break;
    const result = await deliverBatch(campaign, key);
    const { data, error: updateError } = await db
      .from("email_campaigns")
      .update({ lease: null, due_at: null, ...result })
      .eq("id", campaign.id)
      .eq("lease", campaign.lease)
      .select("id")
      .maybeSingle();
    if (updateError || !data) throw new Error("Could not confirm campaign progress");
    processed++;
    if (result.status !== "scheduled") {
      await recordAudit({
        action: `email.${result.status}`,
        entityType: "email_campaign",
        entityId: campaign.id,
        details: { accepted: result.accepted_count ?? campaign.accepted_count },
      });
    }
    if (target && (result.status !== "scheduled" || result.last_error)) break;
  }
  return { processed };
}
