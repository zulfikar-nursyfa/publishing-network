import Link from "next/link";
import { Card, linkClass, Table, Td, Th } from "@/components/ui";
import { humanLabel } from "@/lib/list-labels";
import { formatUsd } from "@/lib/costs";
import { duration, percent } from "@/lib/pipeline";

export function Output({ report, totals }) {
  const { daily, slots, events } = report;
  const peak = Math.max(1, ...daily.flatMap((d) => [d.drafts ?? 0, d.published]));
  const sparse = daily.length > 7;
  return (
    <Card
      title="Daily output"
      description={`${report.queued} jobs created · ${totals.drafts} drafts completed · ${totals.published} automated articles published`}
    >
      <div className="flex gap-5 text-xs">
        <span>
          <span className="mr-1 inline-block size-2.5 bg-blue-700 dark:bg-blue-400" />
          Drafts
        </span>
        <span>
          <span className="mr-1 inline-block size-2.5 bg-muted-foreground" />
          Published
        </span>
      </div>
      <div className="relative mt-4 mb-9 ml-9 h-40 lg:h-56 text-[13px] text-muted-foreground">
        {[peak, Math.floor(peak / 2), 0]
          .filter((value, i, a) => a.indexOf(value) === i)
          .map((value) => (
            <div key={value} className="absolute w-full border-t" style={{ bottom: (value / peak) * 100 + "%" }}>
              <span className="absolute right-full mr-2 -translate-y-1/2">{value}</span>
            </div>
          ))}
        <div className="absolute inset-0 flex">
          {daily.map(({ day, drafts, published }, i) => {
            const label = `${day} UTC · ${drafts ?? 0} drafts · ${published} published`;
            return (
              <div
                className="group relative flex min-w-0 flex-1 items-end justify-center hover:bg-muted/30 focus-visible:outline-ring"
                key={day}
                role="img"
                aria-label={label}
                tabIndex={0}
              >
                <div
                  className="w-[32%] max-w-7 bg-blue-700 dark:bg-blue-400"
                  style={{ height: ((drafts ?? 0) / peak) * 100 + "%" }}
                />
                <div
                  className="w-[32%] max-w-7 bg-muted-foreground"
                  style={{ height: (published / peak) * 100 + "%" }}
                />
                {(!sparse || i % 6 === 2) && (
                  <span
                    className={
                      "absolute top-full mt-1 whitespace-nowrap " + (!sparse && i % 2 === 1 ? "hidden sm:block" : "")
                    }
                  >
                    {new Date(day).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" })}
                  </span>
                )}
                <span
                  aria-hidden
                  className={
                    "absolute bottom-1/2 z-10 hidden w-max rounded bg-foreground px-2 py-1 text-background group-hover:block group-focus:block " +
                    (i < daily.length / 2 ? "left-0" : "right-0")
                  }
                >
                  {day} UTC
                  <br />
                  {drafts ?? 0} drafts
                  <br />
                  {published} published
                </span>
              </div>
            );
          })}
        </div>
      </div>
      <div className="flex flex-wrap justify-between gap-2 border-t pt-3 text-sm">
        <span>Publishing slots filled</span>
        <strong>
          {slots.filled} / {slots.total} · {percent(slots.filled, slots.total)}
        </strong>
      </div>
      <p className="mt-1 text-[13px] text-muted-foreground">
        {slots.skipped} skipped ({slots.empty} without an approved article) · {slots.failed} failed · {events.stale}{" "}
        stories expired in the queue
      </p>
    </Card>
  );
}

export function Timings({ report, totals }) {
  const rows = report.timings ?? [];
  const thresholds = { "Draft generation": 3600, Recheck: 600 };
  return (
    <Card title="Turnaround time" description="95% of samples finished within the P95 time.">
      <Table className="-mx-1 [&_td]:px-1 [&_td]:py-2 [&_th]:px-1">
        <thead>
          <tr>
            <Th>Milestone</Th>
            <Th className="text-right">Count</Th>
            <Th className="text-right">Median</Th>
            <Th className="text-right">P95</Th>
          </tr>
        </thead>
        <tbody>
          {[
            "Draft generation",
            "First AI call",
            "AI time per draft",
            "Recheck",
            "Earlier rechecks to verification",
            "Editorial approval",
          ].map((label) => {
            const row = rows.find((t) => t.label === label);
            if (!row && label.startsWith("Earlier")) return null;
            return (
              <tr key={label}>
                <Td>{label}</Td>
                <Td className="text-right">{row?.samples ?? 0}</Td>
                <Td className="text-right whitespace-nowrap">{duration(row?.duration[0])}</Td>
                <Td
                  className={
                    "text-right whitespace-nowrap" + (row?.duration[1] > thresholds[label] ? " text-destructive" : "")
                  }
                >
                  {duration(row?.duration[1])}
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <p className="mt-3 text-[13px] text-muted-foreground">
        Draft and first call times start at queue entry. AI time sums completed calls for those drafts. Approval starts
        at article creation. Earlier rechecks use the last saved verification only. P95 above 1 hour for drafts or 10
        minutes for rechecks is highlighted.
      </p>
      <p className="mt-2 text-sm">
        {report.events.requested} rechecks requested by editors · {totals.rechecks} recorded completions ·{" "}
        {totals.recheckFailed} failures
      </p>
    </Card>
  );
}

export function Failures({ report, totals, website }) {
  return (
    <Card
      title="Failures by cause"
      description={`${totals.failed} draft failures · ${totals.recheckFailed} recheck failures`}
      actions={
        <Link className={linkClass + " text-sm"} href={`/jobs?status=failed&website=${website}`}>
          Failed jobs
        </Link>
      }
    >
      {report.failures ? (
        <ul className="divide-y">
          {report.failures.map((row) => (
            <li className="flex items-center justify-between gap-2 py-2" key={row.step + row.reason + row.recheck}>
              <div>
                <Link className={linkClass} href={`/jobs/${row.latest}`}>
                  {row.reason}
                  <span className="block text-[13px] font-normal text-muted-foreground">
                    {humanLabel(row.step)} · Open latest job
                  </span>
                </Link>
              </div>
              <strong>{row.total}</strong>
            </li>
          ))}
        </ul>
      ) : (
        <p>No recorded failures for this period.</p>
      )}
      {report.sourceIssues && (
        <details className="mt-2 border-t pt-3">
          <summary className="cursor-pointer font-medium">Source collection issues</summary>
          <p className="mt-1 text-[13px] text-muted-foreground">A failure can mention more than one issue.</p>
          {report.sourceIssues.map(({ issue, total }) => (
            <div key={issue} className="mt-2 flex justify-between">
              <span>{issue}</span>
              <span>{total}</span>
            </div>
          ))}
        </details>
      )}
      <p className="mt-3 text-[13px] text-muted-foreground">
        The draft failure rate counts failed runs among completed and failed drafts. Retries within a run, cancellations
        and rechecks are separate.
      </p>
    </Card>
  );
}

export function WorkerSteps({ report, totals }) {
  return (
    <Card
      title="Worker steps"
      description={`${totals.attempts} recorded attempts · ${totals.retries} retries scheduled · ${totals.expired} expired leases reclaimed`}
    >
      {report.stages ? (
        <Table>
          <thead>
            <tr>
              <Th>Step</Th>
              {["Attempts", "Queue median", "Queue P95", "Work median", "Work P95", "Retries", "Deferred"].map(
                (title) => (
                  <Th key={title} className="text-right">
                    {title}
                  </Th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {report.stages.map((row) => (
              <tr key={row.step}>
                <Td>{humanLabel(row.step)}</Td>
                {[
                  row.attempts,
                  ...row.queue.map(duration),
                  duration(row.duration?.[0]),
                  duration(row.duration?.[1]),
                  row.retries,
                  row.deferred,
                ].map((value, i) => (
                  <Td className="text-right whitespace-nowrap" key={i}>
                    {value}
                  </Td>
                ))}
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <p>No worker attempts recorded yet.</p>
      )}
      <p className="mt-3 text-[13px] text-muted-foreground">
        Sorted by total queue time. Queue time starts when the step is due. Work runs from claim to release and excludes
        lost or cancelled work. Step tracking starts with the pipeline migration.
      </p>
    </Card>
  );
}

export function Operations({ report, totals }) {
  return (
    <Card
      title="AI calls"
      description={`${formatUsd(totals.cost)} estimated · ${totals.drafts ? formatUsd(totals.cost / totals.drafts) : "—"} per completed draft including screening, failed work and editor calls`}
    >
      {report.operations ? (
        <Table>
          <thead>
            <tr>
              <Th>Operation / model</Th>
              {["Calls", "Completed", "Failed", "Unsettled", "Median", "P95", "Estimate"].map((title) => (
                <Th key={title} className="text-right">
                  {title}
                </Th>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.operations.map((row) => (
              <tr key={row.operation + row.model}>
                <Td>
                  {humanLabel(row.operation)}
                  <div className="text-[13px] text-muted-foreground">{row.model}</div>
                </Td>
                {[
                  row.calls,
                  row.samples,
                  row.failed,
                  row.open,
                  duration(row.duration?.[0]),
                  duration(row.duration?.[1]),
                  formatUsd(row.cost),
                ].map((value, i) => (
                  <Td className="text-right whitespace-nowrap" key={i}>
                    {value}
                  </Td>
                ))}
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <p>No AI calls in this period.</p>
      )}
      <p className="mt-3 text-[13px] text-muted-foreground">
        Times cover completed calls from reservation to settlement. Reconciled calls count toward the total. Unsettled
        reservations are shown separately in the monthly budget.
      </p>
    </Card>
  );
}
