import { z } from "zod";
import { escapeHtml } from "@/lib/publishing/content";
import { DEFAULT_TIMEZONE, toLocalInput, zonedTimeToUtc } from "@/lib/schedule";

export const SENDER = "Cosmos Creators <contact@cosmoscreators.de>";
export const MAX_RECIPIENTS = 1000;
const email = z.email().max(254);
const validName = z
  .string()
  .max(100)
  .regex(/^[^<>\r\n\0]*$/);

export function formatRecipients(people) {
  return people.map(({ name, email }) => (name ? `${name} <${email}>` : email)).join("\n");
}

export function readRecipients(value) {
  const people = new Map();
  let duplicates = 0;
  const lines = value.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    const named = line.trim().match(/^([^<>]+)<([^<>]+)>$/);
    const name = named?.[1].trim() || "";
    const addresses = named ? [named[2]] : line.split(/[,;\s]+/);
    for (const raw of addresses) {
      const address = raw.trim();
      if (!address && !named) continue;
      if (!email.safeParse(address).success || !validName.safeParse(name).success)
        return { error: `Check the name and email address on line ${i + 1}.` };
      const key = address.toLowerCase();
      const existing = people.get(key);
      if (existing) {
        duplicates++;
        if (!existing.name) existing.name = name;
      } else people.set(key, { name, email: address });
      if (people.size > MAX_RECIPIENTS) return { error: `Use at most ${MAX_RECIPIENTS} recipients per email.` };
    }
  }
  return { people: [...people.values()], duplicates };
}

export function personalize(text, name) {
  return text.replaceAll("{{name}}", () => name);
}

export function emailDirection(language) {
  return language === "ar" ? "rtl" : language === "en" ? "ltr" : "auto";
}

export function messageFor({ subject, body, language }, person) {
  const message = {
    from: SENDER,
    to: [person.email],
    subject: personalize(subject, person.name),
    text: personalize(body, person.name),
  };
  const dir = emailDirection(language);
  if (dir === "auto") return message;
  const align = dir === "rtl" ? "right" : "left";
  const content = escapeHtml(message.text).replace(/\r\n?|\n/g, "<br>");
  message.html = `<div lang="${language}" dir="${dir}" style="direction:${dir};text-align:${align};font-family:Tahoma,Arial,sans-serif;font-size:16px;line-height:1.75;overflow-wrap:anywhere">${content}</div>`;
  return message;
}

function cairoTime(value) {
  if (!z.iso.datetime({ local: true, precision: -1 }).safeParse(value).success) return null;
  const [day, time] = value.split("T");
  const utc = zonedTimeToUtc(day, time, DEFAULT_TIMEZONE);
  return toLocalInput(utc, DEFAULT_TIMEZONE) === value ? utc : null;
}

export function campaignValues({ language, subject, body, recipients, scheduled, deadline, intent }, now = new Date()) {
  const draft = intent === "draft";
  const later = intent === "schedule";
  if (!subject.trim() || subject.length > 200 || /[\r\n\0]/.test(subject))
    return { error: "Enter a single-line subject of up to 200 characters." };
  if ((!draft && !body.trim()) || body.length > 20000 || body.includes("\0"))
    return { error: "Enter a message of up to 20,000 characters." };
  const { people, error } = readRecipients(recipients);
  if (error) return { error };
  if (!draft && !people.length) return { error: "Add at least one recipient." };
  if (!draft && (subject.includes("{{name}}") || body.includes("{{name}}")) && people.some((p) => !p.name))
    return { error: "Add a name for every recipient or remove {{name}}." };
  const start = later || draft ? scheduled && cairoTime(scheduled) : now;
  if ((later || (draft && scheduled)) && (!start || (!draft && start <= now)))
    return { error: "Choose a valid future time in Cairo." };
  let end = deadline && cairoTime(deadline);
  if (deadline && (!end || (start && end <= start))) return { error: "Choose a valid cutoff after the send time." };
  if (!draft) {
    // Keep all automatic retries inside Resend's 24-hour idempotency window.
    const limit = new Date(start.getTime() + 23 * 3600000);
    if (end && end > limit) return { error: "Set the cutoff within 23 hours of the send time or leave it blank." };
    end ||= limit;
  }
  return {
    values: {
      language,
      subject: subject.trim(),
      body,
      recipients: people,
      status: draft ? "draft" : "scheduled",
      scheduled_for: start ? start.toISOString() : null,
      expires_at: end ? end.toISOString() : null,
      due_at: draft ? null : start.toISOString(),
    },
  };
}
