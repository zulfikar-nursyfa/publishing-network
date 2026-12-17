-- Derived data only. Indexing old files must not touch article approvals, image
-- timestamps, draft jobs or WordPress media. A new upload always has a new path.
create table public.featured_image_checks (
  image_id uuid primary key references public.article_images(id) on delete cascade,
  website_id uuid not null references public.websites(id) on delete cascade,
  storage_path text not null,
  hashes jsonb check (jsonb_typeof(hashes) = 'array'),
  size_ok boolean,
  retry_after timestamptz,
  check ((hashes is not null and size_ok is not null and retry_after is null)
    or (hashes is null and size_ok is null and retry_after is not null))
);
alter table public.featured_image_checks enable row level security;
revoke all on public.featured_image_checks from public, anon, authenticated;
grant select, insert, update on public.featured_image_checks to service_role;

create index jobs_article_visual_idx on public.jobs (article_id, website_id)
  where state->'featured_visual' is not null;

-- Use the draft worker's existing signature only for the file it screened.
-- Replaced, moved and demoted images must never keep a stale match.
create view public.featured_image_index with (security_invoker = true) as
select i.id, i.article_id, i.website_id, i.storage_path, a.status = 'approved' as approved,
  coalesce(c.hashes, job.hashes) as hashes,
  coalesce(c.size_ok, case when job.hashes is not null then true end) as size_ok,
  (c.hashes is null and job.hashes is null and (c.retry_after is null or c.retry_after <= now())) as needs_check
from public.article_images i
join public.articles a on a.id = i.article_id and a.website_id = i.website_id
left join public.featured_image_checks c on c.image_id = i.id and c.website_id = i.website_id
  and c.storage_path = i.storage_path
left join lateral (
  select j.state->'featured_visual'->'hashes' as hashes from public.jobs j
  where j.article_id = i.article_id and j.website_id = i.website_id
    and j.state->'featured_visual' is not null
    and j.state->'featured_visual'->>'path' = i.storage_path
    and jsonb_typeof(j.state->'featured_visual'->'hashes') = 'array'
  limit 1
) job on true
where i.role = 'featured' and i.storage_path is not null;
revoke all on public.featured_image_index from public, anon, authenticated;
grant select on public.featured_image_index to service_role;
