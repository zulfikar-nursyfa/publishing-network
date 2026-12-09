import "server-only";
import { allRows } from "@/lib/list-query";
import { localDate } from "@/lib/schedule";

const short = (value) => (value ?? "").slice(0, 300);

function slotIssue(slot, site) {
  const at = new Date(slot.slot_at);
  const date = localDate(at, site.timezone);
  const time = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: site.timezone,
  }).format(at);
  return {
    message: `Publishing slot ${slot.status} at ${time} (${site.timezone}). ${short(slot.note)}`.trim(),
    path: `/websites/${site.id}?section=schedule&period=custom&from=${date}&to=${date}#slot-${slot.id}`,
  };
}

/** Current problems as of the digest cutoff, grouped by active, unmuted website. */
export async function findDailyIssues(db, { from, to }) {
  const inWindow = (query) => query.gte("updated_at", from).lt("updated_at", to).order("updated_at").order("id");
  const [sites, slots, publications, jobs] = await Promise.all([
    allRows(() =>
      db
        .from("websites")
        .select("id, name, timezone")
        .is("archived_at", null)
        .eq("alerts_muted", false)
        .order("name")
        .order("id"),
    ),
    allRows(() =>
      inWindow(
        db
          .from("publish_slots")
          .select("id, website_id, slot_at, status, note, updated_at")
          .in("status", ["skipped", "failed"]),
      ),
    ),
    allRows(() =>
      inWindow(
        db
          .from("publications")
          .select("id, website_id, article_id, attempt_count, max_attempts, last_error, updated_at")
          .eq("status", "failed")
          .gte("attempt_count", 2),
      ),
    ),
    allRows(() =>
      inWindow(
        db.from("job_list").select("id, website_id, story_title, step, last_error, updated_at").eq("status", "failed"),
      ),
    ),
  ]);
  const groups = new Map(sites.map((site) => [site.id, { site, issues: [] }]));

  const add = (rows, kind, describe) => {
    for (const row of rows) {
      const group = groups.get(row.website_id);
      if (!group) continue;
      group.issues.push({
        key: `${kind}:${row.id}:${row.updated_at}`,
        website_id: row.website_id,
        kind,
        ...describe(row, group.site),
      });
    }
  };

  add(slots, "slot", slotIssue);
  add(jobs, "job", (job) => ({
    message:
      `Draft job failed for “${short(job.story_title)}” at the ${job.step.replaceAll("_", " ")} step. ${short(job.last_error)}`.trim(),
    path: `/jobs/${job.id}`,
  }));
  add(publications, "publication", (publication) => ({
    message:
      `WordPress publishing failed ${publication.attempt_count} of ${publication.max_attempts} attempts. ${short(publication.last_error)}`.trim(),
    path: `/articles/${publication.article_id}`,
  }));

  return [...groups.values()].filter(({ issues }) => issues.length > 0);
}
