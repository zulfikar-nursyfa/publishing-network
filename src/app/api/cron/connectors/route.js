import { isCronRequest } from "@/lib/automation/cron";
import { runConnectorMaintenance } from "@/lib/wordpress/connector-worker";

export const maxDuration = 300;

export async function GET(request) {
  if (!isCronRequest(request)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return Response.json(await runConnectorMaintenance(true));
  } catch {
    return Response.json(
      { error: "Connector maintenance failed. Check the deployment and migration 76." },
      { status: 500 },
    );
  }
}
