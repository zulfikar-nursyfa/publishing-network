import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { isFetchableUrl } from "@/lib/automation/public-fetch";

export const limits = {
  batch: 4,
  candidates: 8,
  pages: 4,
  rounds: 2,
  variants: 4,
  requests: 24,
  networkMs: 14000,
  bytes: 48 * 1024 * 1024,
};

// Do not cache access tokens, temporary downloads or tracking fragments in evidence or job state.
export function publicUrl(value, base) {
  if (typeof value !== "string" || !value.trim() || value.length > 2048) return null;
  try {
    const url = new URL(value.trim(), base);
    if (!isFetchableUrl(url.href) || url.href.length > 2048) return null;
    for (const key of [...url.searchParams.keys()]) {
      if (/signature|credential|token|^sig$|^auth|^key$|expires|^policy$|^x-(amz|goog)-/i.test(key)) return null;
      if (/^(utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
    }
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

export function photoKey(value) {
  const url = new URL(value);
  url.pathname = url.pathname.replace(/-\d+x\d+(?=\.\w+$)/i, "");
  for (const key of [...url.searchParams.keys()]) {
    if (/^(w|width|height|h|q|quality|resize|crop|fit|format|dpr)$/i.test(key)) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  return createHash("sha256").update(url.href).digest("hex");
}

const url = z.string().refine((value) => publicUrl(value) === value);
const text = (n) => z.string().trim().max(n).default("");
export const candidateSchema = z.object({
  provider: z.string().regex(/^[a-z_]{1,40}$/),
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  pageUrl: url.refine((value) => value.length <= 500),
  variants: z
    .array(
      z.object({
        url,
        width: z.int().positive().optional(),
        height: z.int().positive().optional(),
      }),
    )
    .min(1)
    .max(limits.variants),
  title: text(250),
  caption: text(500),
  credit: text(200),
  date: text(64),
  evidence: text(600),
  // Only a short opaque search reference may cross a lease.
  reference: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,150}$/)
    .optional(),
});

export const assetKey = (c) => c.provider + ":" + c.id;

export function validCandidates(provider, items) {
  const unique = new Map();
  for (const item of Array.isArray(items) ? items.slice(0, 100) : []) {
    const { data } = candidateSchema.safeParse(item);
    if (data?.provider === provider && !unique.has(data.id)) unique.set(data.id, data);
    if (unique.size >= limits.candidates) break;
  }
  return [...unique.values()];
}
