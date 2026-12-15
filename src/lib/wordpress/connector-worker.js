import "server-only";
import { recordAudit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { createWordPressClient } from "./client";
import { loadConnection } from "./connection";
import { connectorRelease } from "./connector-release";
import { maintainConnector } from "./connector-maintenance";

async function runSite(db, job, release) {
  const { data: site, error } = await db
    .from("websites")
    .select("id,wp_base_url,wp_username")
    .eq("id", job.website_id)
    .is("archived_at", null)
    .maybeSingle();
  if (error || !site?.wp_base_url || new URL(site.wp_base_url).protocol !== "https:")
    return { state: "failed", message: "Check the HTTPS site address and connection settings." };
  const connection = await loadConnection(site);
  if (!connection) return { state: "failed", message: "No application password is configured." };
  const client = createWordPressClient(connection, {
    timeoutMs: 50000,
    fetch: (url, init) =>
      fetch(url, {
        ...init,
        redirect: "error",
        signal: init.method === "GET" ? AbortSignal.timeout(12000) : init.signal,
      }),
  });
  return maintainConnector({ client, baseUrl: connection.baseUrl, operation: job.operation, release });
}

async function processClaim(db, job, release) {
  let result;
  try {
    result = await runSite(db, job, release);
  } catch {
    result = { state: "failed", message: "Connection unavailable. Test the WordPress credentials." };
  }
  const { data: saved, error } = await db.rpc("finish_connector_maintenance", {
    site: job.website_id,
    claim: job.lease,
    result: result.state,
    installed: result.installed ?? null,
    detail: result.message ?? null,
  });
  if (error) throw new Error("Could not record connector result");
  if (!saved) return "superseded";
  if (job.requested_by || result.state === "updated" || result.state === "failed") {
    await recordAudit({
      action: "website.connector_" + result.state,
      websiteId: job.website_id,
      entityType: "website",
      entityId: job.website_id,
      actorId: job.requested_by,
      details: { operation: job.operation, target: release.version, ...result },
    });
  }
  return result.state;
}

// Invoked only after requireAdmin or the cron secret check. Claims survive a closed tab or interrupted function.
export async function runConnectorMaintenance(scheduled = false) {
  const db = createAdminClient();
  const release = await connectorRelease();
  const deadline = Date.now() + 180000;
  const counts = {};
  do {
    const { data: jobs, error } = await db.rpc("claim_connector_maintenance", { scheduled, batch_size: 4 });
    if (error) throw new Error("Could not claim connector work. Check migration 76.");
    if (!jobs.length) break;
    const states = await Promise.allSettled(jobs.map((job) => processClaim(db, job, release)));
    for (const result of states) {
      const state = result.status === "fulfilled" ? result.value : "interrupted";
      counts[state] = (counts[state] ?? 0) + 1;
    }
    if (counts.interrupted) throw new Error("Could not record connector results. Interrupted checks will retry.");
  } while (Date.now() < deadline);
  return { version: release.version, counts };
}
