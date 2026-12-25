"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { postEmail } from "@/lib/alerts/email";
import { serverEnv } from "@/lib/env";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { campaignValues, messageFor } from "@/lib/email/message";
import { campaignKey, sendDueEmails } from "@/lib/email/send";

const formSchema = z.object({
  intent: z.enum(["draft", "test", "schedule", "now"]),
  campaign_id: z.uuid(),
  version: z.string().max(40),
  website_id: z.uuid(),
  subject: z.string().max(200),
  body: z.string().max(20000),
  recipients: z.string().max(400000),
  scheduled: z.string().max(16),
  deadline: z.string().max(16),
});

export async function saveCampaign(_previous, formData) {
  const user = await requireAdmin();
  const parsed = formSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Check the website, message and recipient fields." };
  const input = parsed.data;
  const { campaign_id: id, website_id, intent, version } = input;
  const db = await createClient();
  const { data: site, error: siteError } = await db
    .from("websites")
    .select("id")
    .eq("id", website_id)
    .is("archived_at", null)
    .maybeSingle();
  if (siteError || !site) return { error: "Choose an active website." };

  const key = campaignKey();
  if (intent !== "draft" && !key) return { error: "Sending requires a Resend key on the production deployment." };
  if (intent === "test") {
    if (
      !input.subject.trim() ||
      /[\r\n\0]/.test(input.subject) ||
      !input.body.trim() ||
      !z.email().safeParse(user.email).success
    )
      return { error: "Enter a subject and message and check your account email." };
    try {
      const test = messageFor(
        { ...input, subject: `[Test] ${input.subject}` },
        { email: user.email, name: user.profile.full_name || "Test" },
      );
      await postEmail([test], key);
    } catch {
      return { error: "Test failed. Check the sender domain and API key in Resend." };
    }
    await recordAudit({ action: "email.test_sent", entityType: "email_campaign", actorId: user.id });
    return { ok: true, message: `Resend accepted a test for ${user.email}.` };
  }
  if (intent !== "draft" && !serverEnv().CRON_SECRET)
    return { error: "Configure CRON_SECRET for scheduled delivery and retries." };
  const { values, error } = campaignValues(input);
  if (error) return { error };
  const table = createAdminClient().from("email_campaigns");
  const query = version
    ? table.update(values).eq("id", id).eq("website_id", website_id).eq("status", "draft").eq("updated_at", version)
    : table.insert({ ...values, id, website_id, created_by: user.id });
  const { data, error: writeError } = await query.select("id").maybeSingle();
  if (writeError || !data)
    return { error: "Could not save this email. Check for a newer version in Email automation before trying again." };
  await recordAudit({
    action: `email.${intent === "draft" ? "draft_saved" : intent === "now" ? "send_requested" : "scheduled"}`,
    entityType: "email_campaign",
    entityId: id,
    actorId: user.id,
    details: { recipients: values.recipients.length, scheduled_for: values.scheduled_for },
  });
  if (intent === "now") {
    try {
      await sendDueEmails(id);
    } catch {
      // The committed row is recoverable by cron. Never invite a duplicate submission.
      console.error("Campaign awaiting scheduler recovery", id);
    }
  }
  revalidatePath("/emails");
  revalidatePath(`/emails/${id}`);
  redirect(`/emails/${id}`);
}

export async function cancelCampaign(formData) {
  const user = await requireAdmin();
  const id = formData.get("id");
  if (!z.uuid().safeParse(id).success) return { error: "Invalid email." };
  const { data, error } = await createAdminClient()
    .from("email_campaigns")
    .update({ status: "cancelled", due_at: null })
    .eq("id", id)
    .eq("status", "scheduled")
    .select("id")
    .maybeSingle();
  if (error || !data) return { error: "Could not cancel. Refresh to check whether sending has already started." };
  await recordAudit({ action: "email.cancelled", entityType: "email_campaign", entityId: id, actorId: user.id });
  revalidatePath("/emails");
  revalidatePath(`/emails/${id}`);
  return { ok: true, message: "Remaining batches cancelled." };
}
