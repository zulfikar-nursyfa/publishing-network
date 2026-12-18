import "server-only";
import { publicUrl } from "./candidate";

const API = "https://api.shutterstock.com/v2/images";
const identifier = /^[a-zA-Z0-9_-]{1,150}$/;

function vendorUrl(value) {
  if (typeof value !== "string" || !URL.canParse(value)) throw Error("Invalid vendor response");
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !/(^|\.)(shutterstock\.com|picdn\.net|sstk\.io)$/i.test(url.hostname)
  )
    throw Error("Invalid vendor host");
  return url.href;
}

export function mapSearchResponse(body) {
  if (!Array.isArray(body?.data)) throw Error("Malformed stock response");
  return body.data.slice(0, 20).flatMap((item) => {
    const id = String(item?.id ?? "");
    if (!/^\d+$/.test(id)) return [];
    const variants = [];
    for (const asset of [item.assets?.preview_1000, item.assets?.preview, item.assets?.huge_thumb]) {
      const url = publicUrl(asset?.url);
      if (!url) continue;
      try {
        vendorUrl(url);
      } catch {
        continue;
      }
      variants.push({ url, width: asset.width, height: asset.height });
    }
    if (!variants.length) return [];
    return [
      {
        provider: "shutterstock",
        id,
        variants,
        pageUrl: publicUrl(item.url)?.startsWith("https://www.shutterstock.com/")
          ? publicUrl(item.url)
          : "https://www.shutterstock.com/image-photo/" + id,
        caption: typeof item.description === "string" ? item.description.slice(0, 500) : "",
        credit:
          typeof item.contributor?.display_name === "string"
            ? item.contributor.display_name.slice(0, 180) + " / Shutterstock"
            : "Shutterstock",
        reference: typeof body.search_id === "string" && identifier.test(body.search_id) ? body.search_id : undefined,
      },
    ];
  });
}

// Unique provider ID blocks competing sites. Unique article ID prevents automatic
// spending on a different candidate after a crash, timeout or failed final check.
export function purchaseStore(db, article) {
  const owner = { website_id: article.website_id, article_id: article.id, provider: "shutterstock" };
  return {
    async current() {
      const { data, error } = await db
        .from("image_acquisitions")
        .select("*")
        .eq("article_id", owner.article_id)
        .eq("website_id", owner.website_id)
        .eq("provider", owner.provider)
        .maybeSingle();
      if (error) throw Error("Cannot check acquisition");
      return data;
    },
    async reserve(candidate) {
      const { error } = await db.from("image_acquisitions").insert({ ...owner, asset_id: candidate.id, candidate });
      if (error) throw Object.assign(Error("Stock reservation failed"), { conflict: error.code === "23505" });
    },
    async receipt(id, licenseId) {
      const { data, error } = await db
        .from("image_acquisitions")
        .update({ status: "licensed", license_id: licenseId })
        .eq("article_id", owner.article_id)
        .eq("website_id", owner.website_id)
        .eq("provider", owner.provider)
        .eq("asset_id", id)
        .select("asset_id")
        .single();
      if (error || !data) throw Error("Check the stock receipt");
    },
  };
}

export function shutterstock({ env = process.env, fetchImpl = globalThis.fetch, db, article, store }) {
  const {
    SHUTTERSTOCK_CONSUMER_KEY: key,
    SHUTTERSTOCK_CONSUMER_SECRET: secret,
    SHUTTERSTOCK_API_TOKEN: token,
    SHUTTERSTOCK_SUBSCRIPTION_ID: subscription,
  } = env;
  store ??= article && purchaseStore(db, article);
  const configured = [key, secret, token, subscription].every((v) => v?.trim());
  const enabled = env.SHUTTERSTOCK_ENABLE_PURCHASES === "true";
  async function send(path, body, basic = false) {
    if (!configured) throw Error("Missing Shutterstock credentials");
    const response = await fetchImpl(API + path, {
      method: body ? "POST" : "GET",
      redirect: "error",
      cache: "no-store",
      headers: {
        "user-agent": "PublishingNetwork/1.0",
        "content-type": "application/json",
        authorization: basic ? "Basic " + Buffer.from(key + ":" + secret).toString("base64") : "Bearer " + token,
      },
      signal: AbortSignal.timeout(8000),
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw Error("Stock provider unavailable");
    return response.json();
  }
  return {
    name: "shutterstock",
    paid: true,
    warning: !configured
      ? "Configure the four Shutterstock credentials."
      : !enabled
        ? "Shutterstock purchases are disabled."
        : null,
    async discover({ brief, round }) {
      const query = brief.searches[round] || [brief.subject, round ? brief.visible : brief.aliases].join(" ");
      const params = new URLSearchParams({ query, image_type: "photo", safe: "true", per_page: "15", view: "full" });
      return mapSearchResponse(await send("/search?" + params, null, true));
    },
    preview: (variant, net) => net.download(vendorUrl(variant.url), { vendor: true }),
    outstanding: () => store.current(),
    async acquire(candidate, net) {
      const { id, reference } = candidate;
      if (!enabled || !configured || !/^\d+$/.test(id)) throw Error("Purchases disabled");
      const prior = await store.current();
      let licenseId = prior?.license_id,
        url;
      if (prior) {
        if (prior.asset_id !== id || prior.status !== "licensed" || !licenseId || !identifier.test(licenseId))
          throw Error("Manual reconciliation required");
        url = (await send("/licenses/" + licenseId + "/downloads", { size: "huge" })).url;
      } else {
        await store.reserve(candidate);
        const params = new URLSearchParams({ subscription_id: subscription, size: "huge" });
        if (reference) params.set("search_id", reference);
        const response = await send("/licenses?" + params, { images: [{ image_id: id }] });
        const item = response?.data?.find((row) => String(row.image_id) === id);
        if (!item || item.error) throw Error("Manual reconciliation required");
        licenseId = item.license_id && identifier.test(item.license_id) ? String(item.license_id) : null;
        await store.receipt(id, licenseId);
        url = item.download?.url;
      }
      const bytes = await net.download(vendorUrl(url), { vendor: true });
      return { bytes, license: "Shutterstock API image " + id + (licenseId ? ", licence " + licenseId : "") };
    },
  };
}
