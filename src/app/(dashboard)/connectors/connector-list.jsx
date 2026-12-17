"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { queueConnectors } from "@/app/actions/connectors";
import { ActionForm, SubmitButton } from "@/components/form-controls";
import { RelativeTime } from "@/components/relative-time";
import { Badge, EmptyState, PageHeader, buttonClass, inputClass, linkClass } from "@/components/ui";

const statuses = {
  unchecked: ["Unchecked", "gray"],
  queued: ["Queued", "blue"],
  running: ["Checking", "blue"],
  current: ["Current", "green"],
  updated: ["Updated", "green"],
  available: ["Update available", "blue"],
  manual: ["Setup needed", "amber"],
  failed: ["Failed", "red"],
};
const filters = {
  All: Object.keys(statuses),
  Pending: ["queued", "running"],
  Current: ["current", "updated"],
  Available: ["available"],
  "Setup needed": ["manual"],
  Failed: ["failed"],
  Unchecked: ["unchecked"],
};

function Action({ site, update = false, disabled, version }) {
  const label = update ? "Update" : "Check";
  const target = site ? site.domain : "all connected sites, including sites hidden by filters";
  return (
    <ActionForm action={queueConnectors.bind(null, update ? "update" : "check", site?.id ?? null)}>
      <SubmitButton
        variant={update ? "primary" : "secondary"}
        size={site ? "sm" : "default"}
        disabled={disabled}
        pendingLabel="Queuing…"
        confirm={
          update
            ? `Check ${target} and install connector ${version} wherever supported. This leaves articles and themes unchanged.`
            : undefined
        }
        confirmLabel={site ? "Update connector" : "Update all"}
      >
        {!site && (update ? <Download /> : <RefreshCw />)}
        {label}
        {site ? "" : " all"}
        {site && <span className="sr-only"> connector for {site.domain}</span>}
      </SubmitButton>
    </ActionForm>
  );
}

function ConnectorRow({ site, version }) {
  const [label, tone] = statuses[site.state];
  const busy = filters.Pending.includes(site.state);
  return (
    <li className="grid items-center gap-3 p-4 text-sm md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)_auto]">
      <div className="min-w-0 wrap-anywhere">
        <Link href={`/websites/${site.id}/settings`} className={linkClass} dir="auto">
          {site.name}
        </Link>
        <div className="text-muted-foreground">{site.domain}</div>
      </div>
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium tabular-nums">{site.version ?? "Unknown"}</span>
          <Badge dot tone={tone}>
            {site.state === "running" && site.operation === "update" ? "Updating" : label}
          </Badge>
        </div>
        {site.message && <p className="mt-1 text-muted-foreground">{site.message}</p>}
        {site.checked && (
          <p className="mt-1 text-xs text-muted-foreground">
            Checked <RelativeTime value={site.checked} />
            {site.updated && (
              <>
                {" "}
                · Updated <RelativeTime value={site.updated} />
              </>
            )}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2 md:min-w-44 md:justify-end">
        <Action site={site} disabled={busy} />
        {site.state === "manual" ? (
          <a
            href="/api/connector/download"
            download="publishing-network.zip"
            className={buttonClass("secondary", undefined, "sm")}
          >
            Get ZIP
          </a>
        ) : (
          !busy && !filters.Current.includes(site.state) && <Action site={site} update version={version} />
        )}
      </div>
    </li>
  );
}

export function ConnectorList({ sites, version, backHref, busy, filtered, children }) {
  const [filter, setFilter] = useState("All");
  const [query, setQuery] = useState("");
  const router = useRouter();
  const counts = Object.fromEntries(
    Object.entries(filters).map(([key, states]) => [key, sites.filter((site) => states.includes(site.state)).length]),
  );
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(timer);
  }, [busy, router]);
  const visible = sites.filter(
    (site) =>
      filters[filter].includes(site.state) &&
      [site.name, site.domain].some((text) => text.toLowerCase().includes(query.trim().toLowerCase())),
  );
  return (
    <>
      <PageHeader
        title="WordPress connectors"
        back={{ href: backHref, label: "Websites" }}
        description={
          <>
            Latest version {version}. The dashboard checks for updates every 12 hours, even when WordPress scheduling is
            off. {filtered && "Check all and Update all include every network."}
          </>
        }
        actions={
          <>
            <Action disabled={busy || !sites.length} />
            <Action update version={version} disabled={busy || !sites.length} />
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 text-sm">
        <p role="status">
          {counts.Current} of {sites.length} current · {counts.Pending} pending · {counts["Setup needed"]} need setup ·{" "}
          {counts.Failed} failed
        </p>
        <Link href="/docs/connector" className={linkClass}>
          Setup and troubleshooting
        </Link>
      </div>
      <div className="mb-4 flex flex-col gap-2 sm:flex-row">
        <input
          type="search"
          aria-label="Search websites"
          className={inputClass}
          value={query}
          placeholder="Search name or domain"
          onChange={(e) => setQuery(e.target.value)}
        />
        {children}
        <select
          aria-label="Connector status"
          className={inputClass + " sm:max-w-56"}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          {Object.keys(filters).map((key) => (
            <option key={key} value={key}>
              {key} ({counts[key]})
            </option>
          ))}
        </select>
      </div>
      {visible.length ? (
        <ul className="divide-y rounded-lg border bg-card">
          {visible.map((site) => (
            <ConnectorRow key={site.id} site={site} version={version} />
          ))}
        </ul>
      ) : (
        <EmptyState title={sites.length || filtered ? "No matching websites" : "No connected websites"} />
      )}
    </>
  );
}
