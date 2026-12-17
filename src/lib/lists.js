import "server-only";
import { parseListParams, uuidFilter } from "./list-params";
import { loadNetworks, networkOptions, networkParam, sitesInNetwork } from "./network-filter";
import { allRows } from "./list-query";
export { allRows, readList, applyListQuery } from "./list-query";

// Resolve membership with the caller's client. Filter by the resulting IDs before counting and paging.
function networkListState(input, config, networks, network, members, column) {
  const filter = {
    ...uuidFilter("Network", column),
    options: networkOptions(networks, network),
    groups: network === "all" ? {} : { [network]: members.map(({ id }) => id) },
  };
  return parseListParams(input, { ...config, filters: { network: filter, ...config.filters } });
}

export async function websiteListContext(db, input, config) {
  const [networks, allNiches] = await Promise.all([
    loadNetworks(db),
    allRows(() => db.from("niches").select("id, name, network_id").order("name").order("id")),
  ]);
  const network = networkParam(input.network);
  const niches = network === "all" ? allNiches : allNiches.filter((niche) => niche.network_id === network);
  const state = networkListState(input, config, networks, network, niches, "niche_id");
  return { state, niches };
}

export async function listContext(db, input, config) {
  const [networks, allWebsites] = await Promise.all([
    loadNetworks(db),
    allRows(() =>
      db
        .from("websites")
        .select("id, name, timezone, text_direction, archived_at, niche:niches(network_id)")
        .order("name")
        .order("id"),
    ),
  ]);
  const network = networkParam(input.network);
  const websites = sitesInNetwork(allWebsites, network);
  const state = networkListState(input, config, networks, network, websites, config.filters.website?.column);
  const website = websites.find((site) => site.id === state.website);
  return { state, websites, allWebsites, website, timezone: website?.timezone ?? "UTC" };
}

export function filterWebsiteChoices(query, state) {
  if (state.website !== "all") return query.eq("website_id", state.website);
  if (state.network === "all") return query;
  return query.in("website_id", state.config.filters.network.groups[state.network]);
}
