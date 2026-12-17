import { Alert, PageHeader } from "@/components/ui";
import { requireAdmin } from "@/lib/auth";
import { allRows } from "@/lib/lists";
import { createClient } from "@/lib/supabase/server";
import { compareVersions, REQUIRED_PLUGIN_VERSION } from "@/lib/wordpress/client";
import { NetworkFilter } from "@/components/network-filter";
import { loadNetworks, networkParam, networkHref, sitesInNetwork } from "@/lib/network-filter";
import { ConnectorList } from "./connector-list";

export const metadata = { title: "WordPress connectors" };
export const maxDuration = 300;

function connectorRow({ id, name, domain, wp_plugin_version: version, connector_maintenance: record }) {
  const job = Array.isArray(record) ? record[0] : record;
  let state = job?.state ?? "unchecked";
  // A release or a fresh Test connection can invalidate an earlier check.
  if (version && ["current", "updated", "available", "manual"].includes(state)) {
    if (compareVersions(version, REQUIRED_PLUGIN_VERSION) >= 0) {
      if (state !== "updated") state = "current";
    } else if (state !== "manual") state = "available";
  }
  return {
    id,
    name,
    domain,
    version,
    state,
    operation: job?.operation,
    checked: job?.checked_at,
    updated: job?.updated_at,
    message: state === job?.state ? job.message : null,
  };
}

export default async function ConnectorsPage({ searchParams }) {
  await requireAdmin();
  const db = await createClient();
  const network = networkParam((await searchParams).network);
  let websites, networks;
  try {
    [networks, websites] = await Promise.all([
      loadNetworks(db),
      allRows(() =>
        db
          .from("websites")
          .select(
            "id,name,domain,wp_plugin_version,niche:niches(network_id),connector_maintenance(state,operation,message,checked_at,updated_at)",
          )
          .is("archived_at", null)
          .not("wp_base_url", "is", null)
          .neq("wp_base_url", "")
          .order("name")
          .order("id"),
      ),
    ]);
  } catch {
    return (
      <>
        <PageHeader title="WordPress connectors" back={{ href: "/websites", label: "Websites" }} />
        <Alert tone="error">Could not load connector status. Check the database connection and migration 76.</Alert>
      </>
    );
  }
  const sites = sitesInNetwork(websites, network).map(connectorRow);
  return (
    <ConnectorList
      sites={sites}
      version={REQUIRED_PLUGIN_VERSION}
      backHref={networkHref("/websites", network)}
      filtered={network !== "all"}
      busy={websites.some((site) => ["running", "queued"].includes(connectorRow(site).state))}
    >
      <NetworkFilter path="/connectors" networks={networks} network={network} />
    </ConnectorList>
  );
}
