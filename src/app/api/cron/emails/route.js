import { isCronRequest } from "@/lib/automation/cron";
import { sendDueEmails } from "@/lib/email/send";

export const maxDuration = 60;

export async function GET(request) {
  if (!isCronRequest(request)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return Response.json(await sendDueEmails());
  } catch {
    return Response.json({ error: "Email processing failed" }, { status: 500 });
  }
}
