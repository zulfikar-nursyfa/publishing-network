import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { z } from "zod";
import { cancelCampaign } from "@/app/actions/emails";
import { ActionForm, SubmitButton } from "@/components/form-controls";
import { Alert, Card, PageHeader, formatDateTime } from "@/components/ui";
import { requireAdmin } from "@/lib/auth";
import { newYearDraft } from "@/lib/email/greeting";
import { emailDirection, SENDER } from "@/lib/email/message";
import { campaignKey } from "@/lib/email/send";
import { serverEnv } from "@/lib/env";
import { createClient } from "@/lib/supabase/server";
import { DEFAULT_TIMEZONE, toLocalInput } from "@/lib/schedule";
import { CampaignStatus } from "../status";
import { Composer } from "./composer";

export const metadata = { title: "Email details" };
export const maxDuration = 60;
const back = { href: "/emails", label: "Email automation" };
const local = (value) => (value ? toLocalInput(new Date(value), DEFAULT_TIMEZONE) : "");

export default async function CampaignPage({ params, searchParams }) {
  const user = await requireAdmin();
  const { id } = await params;
  if (id !== "new" && !z.uuid().safeParse(id).success) notFound();
  const db = await createClient();
  const { data: campaign, error } =
    id === "new" ? {} : await db.from("email_campaigns").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error("Could not load email");
  if (id !== "new" && !campaign) notFound();

  if (!campaign || campaign.status === "draft") {
    const greeting = (await searchParams).template === "new-year";
    const initial = campaign
      ? { ...campaign, scheduled: local(campaign.scheduled_for), deadline: local(campaign.expires_at) }
      : { id: randomUUID(), ...(greeting ? newYearDraft : {}) };
    return (
      <>
        <PageHeader back={back} title={campaign ? "Edit draft" : "New email"} description={`From ${SENDER}`} />
        <Composer
          key={initial.id}
          initial={initial}
          userEmail={user.email}
          canSend={!!campaignKey()}
          cron={!!serverEnv().CRON_SECRET}
        />
      </>
    );
  }
  const { status, accepted_count, recipient_count, language } = campaign;
  const dir = emailDirection(language);
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        back={back}
        title={
          <span lang={language} dir={dir} className="block">
            {campaign.subject}
          </span>
        }
        description={`From ${SENDER}`}
        actions={<CampaignStatus campaign={campaign} />}
      />
      <div className="grid items-start gap-4 lg:grid-cols-[21rem_1fr]">
        <Card title="Delivery">
          <div className="space-y-4 text-sm">
            <p className="tabular-nums">
              {accepted_count} of {recipient_count} emails accepted by Resend
            </p>
            <dl className="space-y-2 text-sm">
              {[
                ["Send time", campaign.scheduled_for],
                ["Cutoff", campaign.expires_at],
                ...(status === "scheduled" && campaign.last_error ? [["Next retry", campaign.due_at]] : []),
                ["Last updated", campaign.updated_at],
              ].map(([label, time]) => (
                <div key={label} className="flex justify-between gap-2">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="tabular-nums">{formatDateTime(time, DEFAULT_TIMEZONE)}</dd>
                </div>
              ))}
            </dl>
            <p className="text-xs text-muted-foreground">
              All times are in Cairo. Check Resend for inbox delivery and bounces.
            </p>
            {campaign.last_error && (
              <Alert tone={status === "failed" ? "error" : "warning"}>{campaign.last_error}</Alert>
            )}
            {status === "scheduled" && (
              <ActionForm action={cancelCampaign}>
                <input type="hidden" name="id" value={id} />
                <SubmitButton
                  variant="danger-outline"
                  confirm="Cancel remaining batches? Emails already submitted to Resend cannot be recalled."
                  confirmLabel="Cancel sending"
                >
                  Cancel sending
                </SubmitButton>
              </ActionForm>
            )}
          </div>
        </Card>
        <div className="grid min-w-0 gap-4">
          <Card title="Message">
            <p lang={language} dir={dir} className="whitespace-pre-wrap break-words leading-7">
              {campaign.body}
            </p>
          </Card>
          <Card title={`Recipients (${recipient_count})`}>
            <ul className="max-h-80 divide-y overflow-y-auto text-sm">
              {campaign.recipients.map(({ name, email }, i) => (
                <li key={email} className="flex flex-wrap justify-between gap-2 py-2">
                  <span className="min-w-0 break-all">
                    {name && <bdi>{name} · </bdi>}
                    {email}
                  </span>
                  {i < accepted_count && <span className="text-muted-foreground">Accepted</span>}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
