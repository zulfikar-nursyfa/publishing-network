import { z } from "zod";
import { notFound } from "next/navigation";
import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { allRows } from "@/lib/list-query";
import { formatUsd } from "@/lib/costs";
import { humanLabel } from "@/lib/list-labels";
import { duration, pipelineSummary } from "@/lib/pipeline";
import { Alert, Card, inputClass, linkClass, PageHeader, Stat } from "@/components/ui";
import { ListForm } from "@/components/list-form";
import { RelativeTime } from "@/components/relative-time";
import { Planner, Refresh } from "./controls";
import { Failures, Operations, Output, Timings, WorkerSteps } from "./history";

export const metadata = { title: "Pipeline health" };

function Live({ report, totals, website }) {
  const { queue, editorial, budget } = report;
  return (
    <Card
      title="Live queue"
      actions={
        <Link className={linkClass + " text-sm"} href={`/jobs?website=${website}`}>
          Draft jobs
        </Link>
      }
    >
      <dl className="space-y-2">
        {[
          ["Ready / running", `${queue.ready} / ${queue.running}`],
          ["Oldest ready step", duration(totals.oldest)],
          ["Delayed / paused", `${queue.delayed} / ${queue.paused}`],
          ["Waiting for budget", queue.budget],
          ["Rechecks in queue or running", queue.rechecks],
          ["Last draft", <RelativeTime key="draft" value={report.lastDraft} />],
          ["Last worker progress", <RelativeTime key="progress" value={report.lastProgress} />],
        ].map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-4 space-y-1 border-t pt-3">
        <div className="flex flex-wrap justify-between gap-2">
          <Link className={linkClass} href="/network#ai">
            Network AI budget
          </Link>
          <span>{totals.remaining == null ? "No cap" : `${formatUsd(totals.remaining)} left`}</span>
        </div>
        {budget.cap > 0 && (
          <div
            role="meter"
            className="h-2 overflow-hidden rounded-sm bg-muted"
            aria-label="Network budget including reservations"
            aria-valuemin={0}
            aria-valuemax={budget.cap}
            aria-valuenow={Math.min(budget.cap, budget.spent + budget.held)}
          >
            <div
              className={
                budget.spent + budget.held >= budget.cap * 0.9 ? "h-full bg-destructive" : "h-full bg-foreground"
              }
              style={{ width: Math.min(100, ((budget.spent + budget.held) / budget.cap) * 100) + "%" }}
            />
          </div>
        )}
        <p className="text-[13px] text-muted-foreground">
          {formatUsd(budget.spent)} estimated this month + {formatUsd(budget.held)} held
          {budget.cap != null ? ` of ${formatUsd(budget.cap)}` : ""}.
        </p>
        <p className="text-[13px] text-muted-foreground">
          {budget.unsettled} unsettled calls · {budget.overdue} older than 10 minutes
        </p>
      </div>
      <div className="mt-4 space-y-1 border-t pt-3">
        <Link className={linkClass} href={`/review?status=in_review&origin=automated&website=${website}`}>
          {editorial.review} in review
        </Link>
        <p className="text-[13px] text-muted-foreground">
          {editorial.aged} older than 24 hours · {editorial.stocked} of {report.sites} sites have approved articles
        </p>
      </div>
    </Card>
  );
}

export default async function PipelinePage({ searchParams }) {
  await requireAdmin();
  const params = await searchParams;
  const days = Number(z.enum(["1", "7", "30"]).catch("7").parse(params.days));
  const website = z
    .union([z.uuid(), z.literal("all")])
    .catch("all")
    .parse(params.website);
  const db = await createClient();
  const [sites, { data: report, error }] = await Promise.all([
    allRows(() => db.from("websites").select("id,name").is("archived_at", null).order("name").order("id")),
    db.rpc("pipeline_health", { days, site: website === "all" ? null : website }),
  ]);
  if (error) {
    if (error.code !== "PGRST202") throw new Error(error.message);
    return (
      <>
        <PageHeader title="Pipeline health" />
        <Alert tone="warning">
          Pipeline reporting needs database migration 74. Other reports are still available in{" "}
          <Link className={linkClass} href="/status">
            Status report
          </Link>
          .
        </Alert>
      </>
    );
  }
  if (website !== "all" && !report.sites) notFound();
  const totals = pipelineSummary(report);
  const { queue, editorial } = report;
  const warnings = [
    report.paused && "Network automation is paused.",
    totals.remaining === 0 && "The monthly network AI limit has been reached.",
    queue.budget > 0 && `AI budget limits are blocking ${queue.budget} jobs.`,
    totals.stalled && "Ready work has had no worker progress for 15 minutes.",
    queue.unselected > 0 && `${queue.unselected} queued jobs need story selection.`,
    queue.expired > 0 && `${queue.expired} running jobs have expired leases.`,
    !editorial.approved && editorial.review > 0 && "No automated articles are approved for publishing.",
  ].filter(Boolean);
  return (
    <div className="space-y-4 text-sm tabular-nums">
      <PageHeader
        title="Pipeline health"
        description={`${report.sites} ${report.sites === 1 ? "website" : "websites"} · ${report.target} scheduled articles per day`}
        actions={<Refresh now={report.now} />}
      />
      <ListForm path="/pipeline" key={website + days}>
        <div className="flex items-center gap-2">
          <select name="website" aria-label="Website" className={inputClass + " sm:max-w-72"} defaultValue={website}>
            <option value="all">All websites</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <select name="days" aria-label="Reporting period" className={inputClass + " sm:w-40"} defaultValue={days}>
            <option value="1">Today</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
          </select>
          <span className="hidden shrink-0 text-sm text-muted-foreground sm:inline">Includes today · UTC</span>
        </div>
      </ListForm>
      {warnings.length > 0 && (
        <Alert tone="warning">
          {warnings.join(" ")}{" "}
          <Link className={linkClass} href="/status">
            Open issues
          </Link>
        </Alert>
      )}
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border lg:grid-cols-4">
        <Stat
          label="Drafts completed"
          value={totals.drafts}
          hint={`${report.daily.at(-1).drafts ?? 0} today · target ${report.target}/day`}
        />
        <Stat
          label="Draft failure rate"
          value={totals.failureRate}
          hint={`${totals.failed} failed runs`}
          alert={totals.failed > 0 && totals.failed / (totals.failed + totals.drafts) > 0.1}
        />
        <Stat
          label="Approved now"
          value={editorial.approved}
          hint={`${editorial.approvals} approvals in period`}
          href={`/review?status=approved&origin=automated&website=${website}`}
        />
        <Stat
          label="Published"
          value={totals.published}
          hint={`${report.slots.skipped} skipped slots`}
          href="/status"
        />
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(19rem,1fr)]">
        <Output report={report} totals={totals} />
        <Live report={report} totals={totals} website={website} />
        <Timings report={report} totals={totals} />
        <Failures report={report} totals={totals} website={website} />
      </div>
      {report.attention && (
        <Card
          title="Active jobs"
          description="Running jobs first, then the longest waits. Times show when each step started, was blocked or became due."
          actions={
            <Link className={linkClass} href={`/jobs?website=${website}`}>
              All active jobs
            </Link>
          }
        >
          <ul className="divide-y">
            {report.attention.map((job) => (
              <li key={job.id}>
                <Link
                  className="grid grid-cols-[1fr_auto] items-center gap-x-4 py-2 hover:underline sm:grid-cols-[2fr_1fr_1fr_7rem]"
                  href={`/jobs/${job.id}`}
                >
                  <span className="truncate font-medium" dir="auto">
                    {job.name}
                  </span>
                  <span className="text-right sm:text-left">{humanLabel(job.step)}</span>
                  <span
                    className={
                      job.state === "running" || job.state === "ready" ? "text-muted-foreground" : "text-destructive"
                    }
                  >
                    {humanLabel(job.state)}
                  </span>
                  <span className="text-right">
                    {job.state === "delayed" ? (
                      "In " + duration(Math.max(0, (Date.parse(job.since) - Date.parse(report.now)) / 1000))
                    ) : (
                      <RelativeTime value={job.since} />
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <WorkerSteps report={report} totals={totals} />
      {website === "all" && (
        <Card
          title="Network capacity"
          description="Model a daily target against the scheduled draft worker. Editorial, budget and provider limits can reduce output."
        >
          <Planner key={report.target} target={report.target} attempts={totals.attempts} measured={totals.measured} />
        </Card>
      )}
      <Operations report={report} totals={totals} />
    </div>
  );
}
