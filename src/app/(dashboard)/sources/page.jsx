import Link from "next/link";
import { Badge, PageHeader, Table, Td, Th } from "@/components/ui";
import { ListToolbar, SortTh } from "@/components/list-controls";
import { ListResults } from "@/components/list-results";
import { RelativeTime } from "@/components/relative-time";
import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { listContext, readList } from "@/lib/lists";
import { sourceList } from "@/lib/list-configs";
import { uuidFilter } from "@/lib/list-params";
import { activeFeedErrors, feedErrorAction } from "@/lib/feed-health";
export default async function SourcesPage({ searchParams }) {
  const user = await requireUser();
  const db = await createClient();
  const { state, websites } = await listContext(db, await searchParams, {
    ...sourceList,
    filters: { website: uuidFilter("Website"), ...sourceList.filters },
  });
  const names = new Map(websites.map((site) => [site.id, site.name]));
  const result = await readList(() => {
    let query = db.from("content_sources").select("*, websites!inner(archived_at, niche_id)", { count: "exact" });
    if (state.errors === "errors" && state.active === "yes") return activeFeedErrors(query);
    if (state.errors === "errors") query = query.not("last_error", "is", null);
    return query;
  }, state);
  return (
    <>
      <PageHeader
        title="Source feeds"
        description="Check the latest result for each feed. Sources without a feed can still be used for research."
      />
      <ListToolbar path="/sources" state={state} websites={websites} />
      <ListResults
        result={result}
        path="/sources"
        state={state}
        title="No sources yet"
        empty="Add approved sources in website settings."
      >
        <Table>
          <thead>
            <tr>
              <SortTh path="/sources" state={state} column="name">
                Source
              </SortTh>
              <Th>Website</Th>
              <Th>Status</Th>
              <Th>Last error / next step</Th>
              <SortTh path="/sources" state={state} column="checked">
                Checked
              </SortTh>
            </tr>
          </thead>
          <tbody>
            {result.data.map((source) => {
              const settings = `/websites/${source.website_id}/settings?section=sources&q=${encodeURIComponent(source.name)}`;
              const niche = source.niche_source_id && source.websites?.niche_id;
              return (
                <tr key={source.id}>
                  <Td>
                    <Link className="font-medium hover:underline" href={settings}>
                      {source.name}
                    </Link>
                    <span className="block text-xs text-muted-foreground capitalize">{source.kind}</span>
                  </Td>
                  <Td>{names.get(source.website_id)}</Td>
                  <Td>
                    {!source.active ? (
                      <Badge dot>disabled</Badge>
                    ) : !source.feed_url ? (
                      <Badge>research only</Badge>
                    ) : source.last_error ? (
                      <Badge tone="red" dot>
                        error
                      </Badge>
                    ) : source.last_checked_at ? (
                      <Badge tone="green" dot>
                        healthy
                      </Badge>
                    ) : (
                      <Badge>awaiting check</Badge>
                    )}
                  </Td>
                  <Td className="min-w-52 max-w-md text-sm">
                    {source.last_error ? (
                      <>
                        <span
                          className={source.active && source.feed_url ? "text-destructive" : "text-muted-foreground"}
                        >
                          {source.last_error}
                        </span>
                        {source.active && source.feed_url ? (
                          <p className="mt-1 text-xs text-muted-foreground">{feedErrorAction(source.last_error)}</p>
                        ) : null}
                        {user.isAdmin && source.active && source.feed_url ? (
                          <Link
                            href={
                              niche ? `/niches?niche=${niche}&source_q=${encodeURIComponent(source.name)}` : settings
                            }
                            className="mt-1 inline-block text-xs font-medium underline underline-offset-4"
                          >
                            {niche ? "Manage shared feed" : "Manage feed"}
                          </Link>
                        ) : null}
                      </>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </Td>
                  <Td>
                    <RelativeTime
                      value={source.last_checked_at}
                      timezone={websites.find((site) => site.id === source.website_id)?.timezone}
                    />
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      </ListResults>
    </>
  );
}
