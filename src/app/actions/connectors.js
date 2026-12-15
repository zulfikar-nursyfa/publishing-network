"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin, requireWebsite } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { runConnectorMaintenance } from "@/lib/wordpress/connector-worker";

export async function queueConnectors(task, target) {
  const user = await requireAdmin();
  if (!["check", "update"].includes(task) || !(target === null || z.uuid().safeParse(target).success))
    return { error: "Invalid connector request." };
  if (target) await requireWebsite(target);
  const { data: count, error } = await createAdminClient().rpc("queue_connector_maintenance", {
    task,
    actor: user.id,
    target,
  });
  if (error) return { error: "Could not queue connector work. Check migration 76." };
  if (!count) return { error: "No connected sites are available or the work is already pending." };
  await recordAudit({
    action: "website.connector_queued",
    websiteId: target,
    entityType: target ? "website" : "network",
    entityId: target,
    actorId: user.id,
    details: { task, count },
  });
  after(async () => {
    try {
      await runConnectorMaintenance();
    } catch {
      console.error("Connector worker interrupted. Scheduled maintenance will resume pending work.");
    }
  });
  revalidatePath("/connectors");
  return {
    ok: true,
    message: `${task === "check" ? "Version check" : "Update"} queued for ${count} ${count === 1 ? "website" : "websites"}.`,
  };
}
