import Link from "next/link";
import { Plus } from "lucide-react";
import { requireAdmin } from "@/lib/auth";
import { newYearDraft } from "@/lib/email/greeting";
import { DEFAULT_TIMEZONE, toLocalInput } from "@/lib/schedule";
import { createClient } from "@/lib/supabase/server";
import { emailList } from "@/lib/list-configs";
import { listContext, readList } from "@/lib/lists";
import { ListToolbar } from "@/components/list-controls";
import { ListResults } from "@/components/list-results";
import { ButtonLink, PageHeader, formatDateTime } from "@/components/ui";
import { CampaignStatus } from "./status";

export const metadata = { title: "Email automation" };

export default async function EmailPage({ searchParams }) {
  await requireAdmin();
  const db = await createClient();
  const { state, websites } = await listContext(db, await searchParams, emailList);
  const result = await readList(
    () =>
      db
        .from("email_campaigns")
        .select("id,website_id,subject,status,scheduled_for,updated_at,recipient_count,accepted_count,last_error", {
          count: "exact",
        }),
    state,
    "Africa/Cairo",
  );
  const names = new Map(websites.map((site) => [site.id, site.name]));
  return (
    <>
      <PageHeader
        title="Email automation"
        description="Send individual emails now or schedule them in Cairo time."
        actions={
          <>
            {toLocalInput(new Date(), DEFAULT_TIMEZONE) < newYearDraft.scheduled && (
              <ButtonLink href="/emails/new?template=new-year" variant="secondary">
                New Year greeting
              </ButtonLink>
            )}
            <ButtonLink href="/emails/new">
              <Plus />
              New email
            </ButtonLink>
          </>
        }
      />
      <ListToolbar path="/emails" state={state} websites={websites} searchLabel="Search subjects" />
      <ListResults
        path="/emails"
        result={result}
        state={state}
        title="No emails yet"
        empty="Create an email to add recipients, preview the message and choose when to send."
      >
        <ul className="divide-y overflow-hidden rounded-lg bg-card">
          {result.data.map((row) => (
            <li key={row.id}>
              <Link
                href={`/emails/${row.id}`}
                className="grid items-center gap-3 px-4 py-4 text-sm hover:bg-muted/50 focus-visible:outline-offset-[-3px] sm:grid-cols-[1fr_auto_auto] sm:gap-6"
              >
                <div className="min-w-0">
                  <p dir="auto" className="truncate font-medium">
                    {row.subject}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {names.get(row.website_id)} · {row.status === "scheduled" ? "Send" : "Updated"}{" "}
                    {formatDateTime(row.status === "scheduled" ? row.scheduled_for : row.updated_at, "Africa/Cairo")}
                  </p>
                </div>
                <div className="flex items-center gap-3 text-xs tabular-nums sm:contents">
                  <span className="text-right text-muted-foreground">
                    {row.status === "draft"
                      ? `${row.recipient_count} recipients`
                      : `${row.accepted_count} of ${row.recipient_count} accepted`}
                  </span>
                  <span className="ml-auto text-right sm:w-28">
                    <CampaignStatus campaign={row} />
                  </span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      </ListResults>
    </>
  );
}
