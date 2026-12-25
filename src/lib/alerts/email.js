import "server-only";
import { serverEnv } from "@/lib/env";

export function emailConfigured() {
  const env = serverEnv();
  return Boolean(env.RESEND_API_KEY && env.ALERT_EMAIL_FROM);
}

/** Sends one plain-text email through the Resend API. Throws when it is not accepted. */
export async function sendEmail({ to, subject, text, idempotencyKey }) {
  const env = serverEnv();
  if (!emailConfigured()) throw new Error("Email is not configured (RESEND_API_KEY and ALERT_EMAIL_FROM)");
  await postEmail({ from: env.ALERT_EMAIL_FROM, to, subject, text }, env.RESEND_API_KEY, idempotencyKey);
}

export async function postEmail(body, apiKey, idempotencyKey) {
  const batch = Array.isArray(body);
  const response = await fetch(`https://api.resend.com/emails${batch ? "/batch" : ""}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (batch) {
    // Provider errors may contain client addresses.
    if (!response.ok) throw new Error(`Resend rejected the batch (${response.status})`);
    const { data } = await response.json();
    if (data?.length !== body.length || !data.every((item) => item.id))
      throw new Error("Resend did not confirm every email");
  } else if (!response.ok)
    throw new Error(`Email was not sent (${response.status}): ${(await response.text()).slice(0, 300)}`);
}
