import { z } from "zod";
import { allRows } from "./list-query";

export const networkParam = (value) => z.uuid().catch("all").parse(value);

export function loadNetworks(db) {
  return allRows(() => db.from("networks").select("id, name").order("sort_order").order("id"));
}

export function networkOptions(networks, selected) {
  const options = networks.map(({ id, name }) => ({ value: id, label: name }));
  if (selected && selected !== "all" && !networks.some(({ id }) => id === selected)) {
    options.push({ value: selected, label: "Unknown network" });
  }
  return [{ value: "all", label: "All networks" }, ...options];
}

export function sitesInNetwork(websites, network) {
  return network === "all" ? websites : websites.filter((site) => site.niche?.network_id === network);
}

export function networkHref(path, network) {
  if (network === "all") return path;
  return `${path}${path.includes("?") ? "&" : "?"}network=${encodeURIComponent(network)}`;
}

// Overview widgets use different tables. Resolve visible membership once, before their counts and limits.
export async function overviewScope(db, network) {
  if (network === "all") return (query) => query;
  const sites = await allRows(() =>
    db.from("websites").select("id, niche:niches!inner(network_id)").eq("niche.network_id", network).order("id"),
  );
  const ids = sites.map(({ id }) => id);
  return (query, column = "website_id") => query.in(column, ids);
}
