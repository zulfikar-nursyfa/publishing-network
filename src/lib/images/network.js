import "server-only";
import { publicRequest, isFetchableUrl, MAX_BYTES } from "@/lib/automation/public-fetch";
import { allowedByRobots } from "@/lib/automation/robots";
import { limits } from "./candidate";

// One shared deadline, robots cache and request allowance per lease, including redirects.
// publicRequest pins DNS and caps every response at 8 MiB, even without Content-Length.
export function network(request = publicRequest, duration = limits.networkMs) {
  let until;
  const robots = new Map();
  let remaining = limits.requests;
  let available = limits.bytes;
  async function requestImpl(url, timeout, accept) {
    until ??= Date.now() + duration;
    const ms = Math.min(until - Date.now(), timeout, 6000);
    if (--remaining < 0 || ms <= 0 || !isFetchableUrl(url.href)) throw Error("Image request limit");
    // Reserve a full response before starting concurrent downloads. Charge failures conservatively.
    if (available < MAX_BYTES) throw Error("Image byte limit");
    available -= MAX_BYTES;
    const response = await request(url, ms, accept);
    available += MAX_BYTES - (response.raw?.length ?? Buffer.byteLength(response.body ?? ""));
    return response;
  }
  return {
    requestImpl,
    robots,
    async download(value, { vendor = false } = {}) {
      if (!isFetchableUrl(value)) throw Error("Invalid image URL");
      const url = new URL(value);
      if (!vendor && !(await allowedByRobots(url, requestImpl, robots))) throw Error("Blocked by robots");
      const result = await requestImpl(url, 6000, "image/jpeg,image/png,image/webp");
      if (result.status !== 200) throw Error("Image unavailable");
      return result.raw;
    },
  };
}
