import Link from "next/link";
import { ListToolbar } from "@/components/list-controls";
import { ListResults } from "@/components/list-results";
import { RelativeTime } from "@/components/relative-time";
import { WebsiteLink } from "@/components/website-link";
import { websiteListContext, readList } from "@/lib/lists";
import { listHref } from "@/lib/list-params";
import { networkHref } from "@/lib/network-filter";
import { websiteList } from "@/lib/list-configs";
import { Archive, ArrowRight, ExternalLink, Globe, Plug, Plus } from "lucide-react";
import {
  Badge,
  ButtonLink,
  ConnectionBadge,
  EmptyState,
  FilterTabs,
  PageHeader,
  Table,
  Td,
  Th,
  linkClass,
} from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Websites" };

function wordPressUrl(site) {
  return (site.wp_base_url || `https://${site.domain}`).replace(/\/+$/, "");
}

export default async function WebsitesPage({ searchParams }) {
  const user = await requireUser();
  const supabase = await createClient();
  const { state, niches } = await websiteListContext(supabase, await searchParams, websiteList);
  const showArchived = state.status === "archived";
  const showLinks = state.status === "wordpress";
  const result = await readList(() => {
    let query = supabase.from("website_list").select("*", { count: "exact" });
    if (state.status === "archived") query = query.not("archived_at", "is", null);
    else if (state.status === "active") query = query.is("archived_at", null);
    if (state.problem === "budget") query = query.eq("near_budget", true);
    if (state.problem === "traffic") query = query.not("traffic_error", "is", null);
    return query;
  }, state);
  const websites = result.data;

  return (
    <>
      <PageHeader
        title="Websites"
        description={`${result.count ?? 0} ${showArchived ? "archived " : state.status === "active" ? "active " : ""}website${result.count === 1 ? "" : "s"}.`}
        actions={
          user.isAdmin ? (
            <>
              <ButtonLink variant="secondary" href={networkHref("/connectors", state.network)}>
                <Plug />
                Connectors
              </ButtonLink>
              <ButtonLink href="/websites/new">
                <Plus />
                Add website
              </ButtonLink>
            </>
          ) : null
        }
      />

      <FilterTabs
        active={state.status}
        items={["active", "archived", "all", "wordpress"].map((key) => ({
          key,
          label: key === "wordpress" ? "WordPress" : key,
          href: listHref("/websites", state, { status: key }),
        }))}
      />
      <ListToolbar
        path="/websites"
        state={state}
        searchLabel="Search name or domain"
        tabFilter="status"
        choices={{
          niche: [
            { value: "all", label: "All niches" },
            ...niches.map((niche) => ({ value: niche.id, label: niche.name })),
          ],
        }}
      />
      <ListResults
        result={result}
        path="/websites"
        state={state}
        title={showArchived ? "No archived websites" : "No websites yet"}
        empty={
          showArchived ? (
            "Archived websites appear here."
          ) : user.isAdmin ? (
            <Link href="/websites/new">Connect a WordPress website to start publishing.</Link>
          ) : (
            "Ask an administrator to assign a website."
          )
        }
      >
        {websites && websites.length > 0 && showLinks ? (
          <Table>
            <thead>
              <tr>
                <Th>Website</Th>
                <Th>Site</Th>
                <Th>Admin</Th>
              </tr>
            </thead>
            <tbody>
              {websites.map((site) => {
                const url = wordPressUrl(site);
                return (
                  <tr key={site.id}>
                    <Td>
                      <Link href={`/websites/${site.id}`} className={linkClass}>
                        {site.name}
                      </Link>
                      <span className="ml-2 text-xs uppercase text-muted-foreground">{site.language}</span>
                      {site.archived_at ? (
                        <Badge tone="red" className="ml-2">
                          archived
                        </Badge>
                      ) : null}
                    </Td>
                    <Td>
                      <WebsiteLink href={url} className="font-medium">
                        {url.replace(/^https?:\/\//, "")}
                      </WebsiteLink>
                    </Td>
                    <Td>
                      <a
                        href={`${url}/wp-admin/`}
                        target="_blank"
                        rel="noreferrer"
                        className={`${linkClass} inline-flex items-center gap-1`}
                      >
                        wp-admin
                        <ExternalLink className="size-3.5" />
                      </a>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        ) : websites && websites.length > 0 ? (
          <div className="@container">
            <div className="grid grid-cols-1 gap-4 @min-[37rem]:grid-cols-2 @min-[56rem]:grid-cols-3 @min-[75rem]:grid-cols-4">
              {websites.map((site) => (
                <div
                  key={site.id}
                  className="group relative isolate flex min-w-0 flex-col rounded-lg bg-card p-5 transition-colors hover:ring-1 hover:ring-input"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-xs font-semibold uppercase text-muted-foreground">
                        {site.language}
                      </span>
                      <div className="min-w-0">
                        <Link
                          href={`/websites/${site.id}`}
                          className="block font-semibold outline-none group-hover:text-primary after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring"
                        >
                          <span className="block truncate">{site.name}</span>
                        </Link>
                        <div className="truncate text-xs text-muted-foreground">
                          <WebsiteLink href={`https://${site.domain}`} className="relative z-10">
                            {site.domain}
                          </WebsiteLink>
                        </div>
                      </div>
                    </div>
                    <ArrowRight className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                  </div>
                  <div className="mt-5 flex flex-wrap gap-1.5">
                    <ConnectionBadge website={site} />
                    {site.automation_paused ? (
                      <Badge dot>paused</Badge>
                    ) : (
                      <Badge tone="green" dot>
                        {site.daily_quota}/day
                      </Badge>
                    )}
                    {site.archived_at ? <Badge tone="red">archived</Badge> : null}
                  </div>
                  <div className="mt-3 text-xs text-muted-foreground">
                    Last published: <RelativeTime value={site.last_published_at} timezone={site.timezone} />
                  </div>
                  <div className="mt-4 flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t pt-3 text-xs text-muted-foreground">
                    <span className="truncate">
                      {site.language === "ar" ? "Arabic (RTL)" : "English"}
                      {site.niche_name ? ` · ${site.niche_name}` : ""}
                    </span>
                    <span className="shrink-0 truncate">{site.timezone}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <EmptyState
            icon={showArchived ? Archive : Globe}
            title={showArchived ? "No archived websites" : "No websites yet"}
            action={
              !showArchived && user.isAdmin ? (
                <ButtonLink href="/websites/new">
                  <Plus />
                  Add website
                </ButtonLink>
              ) : null
            }
          >
            {showArchived
              ? "Archived websites appear here. Nothing is deleted when a site is archived."
              : "Connect a WordPress site to start publishing."}
          </EmptyState>
        )}
      </ListResults>
    </>
  );
}
