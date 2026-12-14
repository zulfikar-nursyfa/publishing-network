export function duration(seconds) {
  if (seconds == null) return "—";
  if (seconds < 59.95) return `${Number(seconds.toFixed(1))}s`;
  if (seconds < 3599.5) {
    const rounded = Math.round(seconds);
    return `${Math.floor(rounded / 60)}m${rounded % 60 ? ` ${rounded % 60}s` : ""}`;
  }
  const minutes = Math.round(seconds / 60);
  const remainder = minutes % 60;
  return `${Math.floor(minutes / 60)}h${remainder ? ` ${remainder}m` : ""}`;
}

export const percent = (part, total) => (total ? `${Number(((part / total) * 100).toFixed(1))}%` : "—");

export function pipelineSummary(report) {
  const { daily, queue, now, lastProgress, budget } = report;
  const sum = (key) => daily.reduce((total, day) => total + (day[key] ?? 0), 0);
  const drafts = sum("drafts");
  const failed = sum("failed");
  const attempts = sum("attempts");
  const measured = sum("measured");
  const elapsed = (stamp) => (Date.parse(now) - Date.parse(stamp)) / 1000;
  const remaining =
    budget.cap == null ? null : Math.max(0, Number((budget.cap - budget.spent - budget.held).toFixed(8)));
  return {
    drafts,
    failed,
    attempts,
    measured,
    remaining,
    failureRate: percent(failed, drafts + failed),
    published: sum("published"),
    rechecks: sum("rechecked"),
    recheckFailed: sum("recheck_failed"),
    retries: sum("retries"),
    expired: sum("expired"),
    oldest: queue.oldest ? elapsed(queue.oldest) : null,
    stalled: Boolean(queue.ready && elapsed(queue.oldest) >= 900 && (!lastProgress || elapsed(lastProgress) >= 900)),
    cost: (report.operations ?? []).reduce((total, row) => total + Number(row.cost), 0),
  };
}

// One lease per minute. Use all recorded attempts, including failed work and rechecks, per measured draft.
export function capacity(attempts, measured, target, workers) {
  const steps = measured ? Math.max(7, attempts / measured) : 7;
  const slots = workers * 1440;
  return { steps, slots, demand: Math.ceil(target * steps), ceiling: Math.floor(slots / steps) };
}
