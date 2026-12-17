import { networkHref } from "@/lib/network-filter";
import Link from "next/link";
import { Alert, Badge, Card } from "./ui";
import { allRows } from "@/lib/lists";
import { failedJobList, recentFailedJobs } from "@/lib/list-configs";
import { dateBounds, listHref, parseListParams } from "@/lib/list-params";
import { activeFeedErrors } from "@/lib/feed-health";
import { DraftJobState } from "./draft-job-state";

export async function AttentionPanel({ db, scope, network }) {
  const failed = parseListParams(recentFailedJobs, failedJobList);
  const { from, to } = dateBounds(failed);
  const definitions = [
    [
      "Articles waiting for review",
      "/review?status=in_review&website=all",
      db.from("articles").select("id", { count: "exact", head: true }).eq("status", "in_review"),
    ],
    [
      "Failed draft jobs · last 7 days",
      listHref("/jobs", failed),
      db
        .from("job_list")
        .select("id", { count: "exact", head: true })
        .eq("status", failed.status)
        .gte(failedJobList.dateColumn, from)
        .lt(failedJobList.dateColumn, to),
    ],
    [
      "Failed publications",
      "/articles?publication=failed&website=all",
      db.from("publications").select("article_id", { count: "exact", head: true }).eq("status", "failed"),
    ],
    [
      "Websites near their AI limit",
      "/websites?problem=budget",
      db
        .from("website_list")
        .select("id", { count: "exact", head: true })
        .eq("near_budget", true)
        .is("archived_at", null),
      "id",
    ],
    [
      "Enabled feeds with errors",
      "/sources?errors=errors&active=yes&website=all",
      activeFeedErrors(
        db.from("content_sources").select("id, websites!inner(archived_at)", { count: "exact", head: true }),
      ),
    ],
    [
      "Traffic sync errors",
      "/websites?problem=traffic",
      db
        .from("websites")
        .select("id", { count: "exact", head: true })
        .not("traffic_error", "is", null)
        .is("archived_at", null),
      "id",
    ],
  ];
  const [results, { data: waiting = [], error: waitingError, count: waitingCount }, slots, names] = await Promise.all([
    Promise.all(definitions.map(([, , query, column]) => scope(query, column))),
    scope(
      db
        .from("job_list")
        .select("*", { count: "exact" })
        .eq("status", "queued")
        .not("waiting_kind", "is", null)
        .order("waiting_since")
        .limit(3),
    ),
    allRows(() =>
      scope(db.from("slot_attention").select("website_id, total, failed, skipped")).order("website_id"),
    ).catch(() => null),
    allRows(() => scope(db.from("websites").select("id, name"), "id").order("id")).catch(() => []),
  ]);
  const siteName = new Map(names.map((site) => [site.id, site.name]));
  const slotTotal = (slots ?? []).reduce((sum, slot) => sum + Number(slot.total), 0);
  return (
    <Card title="Needs attention" className="mb-6">
      {results.some((result) => result.error) || !slots || waitingError ? (
        <Alert tone="warning">
          Some attention counts are unavailable. Apply pending dashboard migrations or retry.
        </Alert>
      ) : null}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-2">
        {definitions.map(([label, href], index) =>
          results[index].count > 0 ? (
            <Link
              key={href}
              href={networkHref(href, network)}
              className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm hover:bg-muted"
            >
              <span>{label}</span>
              <strong className="tabular-nums">{results[index].count}</strong>
            </Link>
          ) : null,
        )}
        {slots?.length ? (
          <div className="col-span-full rounded-lg border p-3 text-sm">
            <div className="flex items-center justify-between gap-3">
              <span>Publishing slot problems today</span>
              <strong className="tabular-nums">{slotTotal}</strong>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {slots
                .map((slot) => ({ ...slot, name: siteName.get(slot.website_id) ?? "Website" }))
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((slot) => (
                  <Link
                    key={slot.website_id}
                    href={`/websites/${slot.website_id}?section=schedule&period=today&status=problems`}
                    className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-md border px-2 py-1 text-xs hover:bg-muted"
                  >
                    <span dir="auto" className="wrap-anywhere">
                      {slot.name}
                    </span>
                    {Number(slot.failed) > 0 ? (
                      <Badge tone="red" className="px-1.5 py-0 leading-4 tabular-nums">
                        Failed ×{slot.failed}
                      </Badge>
                    ) : null}
                    {Number(slot.skipped) > 0 ? (
                      <Badge tone="amber" className="px-1.5 py-0 leading-4 tabular-nums">
                        Skipped ×{slot.skipped}
                      </Badge>
                    ) : null}
                  </Link>
                ))}
            </div>
          </div>
        ) : null}
      </div>
      {waiting?.length ? (
        <div className="mt-4 space-y-3 border-t pt-4">
          <div className="flex items-center justify-between gap-3 text-sm">
            <h3 className="font-medium">Waiting drafts · {waitingCount}</h3>
            <Link
              href={networkHref("/jobs?status=queued&website=all", network)}
              className="underline underline-offset-4"
            >
              View draft jobs
            </Link>
          </div>
          {waiting.map((job) => (
            <div key={job.id} className="grid gap-2 sm:grid-cols-2">
              <div>
                <Link href={`/jobs/${job.id}`} className="text-sm font-medium hover:underline" dir="auto">
                  {job.story_title}
                </Link>
                <p className="text-xs text-muted-foreground">{job.website_name}</p>
              </div>
              <DraftJobState job={job} timezone={job.timezone} />
            </div>
          ))}
        </div>
      ) : null}
      {results.every((result) => !result.error && result.count === 0) &&
      slots?.length === 0 &&
      !waitingCount &&
      !waitingError ? (
        <p className="text-sm text-muted-foreground">All clear. There are no outstanding problems.</p>
      ) : null}
    </Card>
  );
}
