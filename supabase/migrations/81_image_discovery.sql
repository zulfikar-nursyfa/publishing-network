-- Provider receipts outlive worker leases. Do not delete a reservation to retry a timeout.
create table public.image_acquisitions (
  website_id uuid not null references public.websites(id),
  article_id uuid not null,
  provider text not null,
  asset_id text not null,
  candidate jsonb not null,
  status text not null default 'reserved' check (status in ('reserved','licensed')),
  license_id text,
  created_at timestamptz not null default now(),
  primary key (provider,asset_id),
  unique(provider,article_id)
);

-- Independent of editable credit and licence text. Can precede article creation.
create table public.image_provenance (
  storage_path text primary key,
  website_id uuid not null references public.websites(id) on delete cascade,
  article_id uuid not null,
  identity text not null,
  original_identity text not null,
  photo_date text,
  fields jsonb not null,
  created_at timestamptz not null default now()
);
create index provenance_bytes on public.image_provenance(identity);
create index provenance_original on public.image_provenance(original_identity);
alter table public.image_acquisitions enable row level security;
alter table public.image_provenance enable row level security;
revoke all on public.image_acquisitions, public.image_provenance from public, anon, authenticated;
grant select, insert on public.image_acquisitions, public.image_provenance to service_role;
grant update(status,license_id) on public.image_acquisitions to service_role;

alter table public.article_images add column internal_test boolean not null default false,
  add column provider_asset text;
create index featured_provider_asset on public.article_images(provider_asset)
  where role='featured' and provider_asset is not null;

-- Include the original explicitly warned files without updating their timestamps or approvals.
create function public.is_internal_image(i public.article_images) returns boolean
language sql immutable set search_path='' as $$
  select i.internal_test or position('INTERNAL TEST ONLY. Replace before launch. Publication rights not cleared.'
    in concat_ws(' ',i.credit,i.license,i.caption,i.alt_text)) > 0;
$$;
create view public.outstanding_test_images with (security_invoker=true) as
  select i.website_id,i.article_id,i.id,i.role,i.source_url,i.provider_asset,a.status
  from public.article_images i join public.articles a on a.id=i.article_id and a.website_id=i.website_id
  where public.is_internal_image(i);
revoke all on public.outstanding_test_images from public,anon;
grant select on public.outstanding_test_images to authenticated,service_role;

-- Remember test bytes even after removal. Existing jobs, approvals and article rows are untouched.
insert into public.image_provenance(storage_path,website_id,article_id,identity,original_identity,fields)
select i.storage_path,i.website_id,i.article_id,public.article_image_identity(i.storage_path,i.url),
  public.article_image_identity(i.storage_path,i.url),'{"internal_test":true}'::jsonb
from public.article_images i where i.storage_path is not null and public.is_internal_image(i)
on conflict do nothing;

create function public.apply_image_provenance() returns trigger
language plpgsql security definer set search_path='' as $$
declare p public.image_provenance; key text; same_file boolean := false;
begin
  if tg_op='UPDATE' then
    same_file := (new.storage_path is not distinct from old.storage_path and
      (new.storage_path is not null or new.url is not distinct from old.url))
      or (new.article_id=old.article_id and split_part(new.storage_path,'/',3)<>''
        and split_part(new.storage_path,'/',3)=split_part(old.storage_path,'/',3));
  end if;
  if same_file then
    new.internal_test := public.is_internal_image(old);
    new.provider_asset := old.provider_asset;
  else
    key := public.article_image_identity(new.storage_path,new.url);
    select * into p from public.image_provenance where storage_path=new.storage_path
      and article_id=new.article_id and website_id=new.website_id;
    new.provider_asset := p.fields->>'provider_asset';
    new.internal_test := (tg_op='INSERT' and new.internal_test) or coalesce((p.fields->>'internal_test')::boolean,false)
      or exists(select from public.image_provenance where (identity=key or original_identity=key
        or storage_path=new.storage_path) and fields->>'internal_test'='true');
    if new.provider_asset is not null then
      if key like 'file:%' and key<>p.identity then raise exception 'The stored image changed.'; end if;
      new.focal_x := (p.fields->>'focal_x')::smallint;
      new.focal_y := (p.fields->>'focal_y')::smallint;
      new.caption := p.fields->>'caption';
      new.credit := p.fields->>'credit';
      new.alt_text := p.fields->>'alt_text';
      new.source_url := p.fields->>'source_url';
      new.source_kind := (p.fields->>'source_kind')::public.image_source_kind;
      new.license := p.fields->>'license';
    end if;
  end if;
  new.internal_test := public.is_internal_image(new);
  if new.role='featured' and new.provider_asset is not null and
     (not same_file or old.role is distinct from 'featured') then
    perform pg_advisory_xact_lock(hashtextextended('asset:'||new.provider_asset,0));
    if exists(select from public.article_images where role='featured' and id<>new.id and provider_asset=new.provider_asset)
      then raise exception using errcode='PN001', message='Choose another photograph.'; end if;
  end if;
  if new.internal_test and new.role<>'option' and (not same_file or old.role is distinct from new.role) then
    perform 1 from public.articles where id=new.article_id and website_id=new.website_id
      and status in ('draft','in_review','rejected') for share;
    if not found then raise exception 'Test images require an editable article.'; end if;
  end if;
  return new;
end $$;
revoke all on function public.apply_image_provenance() from public,anon,authenticated;
create trigger article_images_apply_provenance before insert or update on public.article_images
  for each row execute function public.apply_image_provenance();

create function public.block_internal_image_release() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and old.status='approved' then return new; end if;
  if exists(select from public.article_images i
    where (i.article_id=new.id or (tg_op='INSERT' and i.article_id=new.copied_from))
    and i.role in ('featured','inline') and public.is_internal_image(i)) then
    raise exception using errcode='PN003',
      message='INTERNAL TEST ONLY. Replace before launch. Publication rights not cleared.';
  end if;
  return new;
end $$;
revoke all on function public.block_internal_image_release() from public,anon,authenticated;
create trigger articles_block_internal_image before insert or update of status on public.articles
  for each row when (new.status='approved') execute function public.block_internal_image_release();

-- No client-supplied credit, licence or image bytes. Lock both versions and retain
-- the previous file as a selectable option. Migration 79 checks the new file on insert.
create function public.select_image_alternative(target_website uuid,target_article uuid,
  expected_version integer,expected_status text,expected_image uuid,expected_update timestamptz,chosen_path text)
returns uuid language plpgsql security definer set search_path='' as $$
declare prior public.article_images; chosen uuid;
begin
  if not public.can_access_website(target_website) or auth.uid() is null then raise exception 'Website unavailable'; end if;
  perform 1 from public.articles a join public.websites w on w.id=a.website_id
    where a.website_id=target_website and a.id=target_article and a.version=expected_version
      and a.status::text=expected_status and a.status in ('draft','in_review','rejected') and not a.private
      and a.wp_post_id is null and a.published_at is null and a.approved_at is null and w.archived_at is null
      for update of a;
  if not found or exists(select from public.jobs where article_id=target_article and status in ('running','queued'))
    then raise exception 'Article changed or busy. Reload before choosing.'; end if;
  select * into prior from public.article_images where article_id=target_article and website_id=target_website
    and role='featured' for update;
  if prior.id is distinct from expected_image or prior.updated_at is distinct from expected_update or prior.wp_media_id is not null
    then raise exception 'The featured image changed. Reload before choosing.'; end if;
  perform 1 from public.image_provenance p join public.featured_image_candidates c
    using(storage_path,article_id,website_id)
    where p.storage_path=chosen_path and p.article_id=target_article and p.website_id=target_website
      and p.fields->>'provider_asset' is not null and p.created_at>now()-interval '15 minutes' for update of c;
  if not found then raise exception 'Image selection expired.'; end if;
  update public.article_images set role='option' where id=prior.id;
  insert into public.article_images(article_id,website_id,storage_path,role,created_by)
    values(target_article,target_website,chosen_path,'featured',auth.uid()) returning id into chosen;
  return chosen;
end $$;
revoke all on function public.select_image_alternative(uuid,uuid,integer,text,uuid,timestamptz,text) from public,anon;
grant execute on function public.select_image_alternative(uuid,uuid,integer,text,uuid,timestamptz,text) to authenticated;

-- Extend migration 56's editor reservation with the same five-search allowance as jobs.
create or replace function public.reserve_editor_ai_call(target_website uuid, chosen_model text, operation_name text,
  prompt_hash text, prompt_tokens integer, maximum_output_tokens integer)
returns setof public.ai_usage language plpgsql security definer set search_path = '' as $$
declare w public.websites; n public.network_settings; p public.ai_model_prices;
  reservation numeric; site_spend numeric; network_spend numeric;
begin
  if not public.is_system_request() then raise exception 'Service only'; end if;
  if operation_name not in ('seo','screen','search') then raise exception 'Unknown editor operation'; end if;
  if prompt_tokens < 0 or maximum_output_tokens not between 1 and 8192 then raise exception 'Invalid token bounds'; end if;
  perform pg_advisory_xact_lock(210021);
  select * into w from public.websites where id = target_website;
  if w.id is null or w.archived_at is not null then raise exception 'Website is archived'; end if;
  select * into n from public.network_settings where id;
  select * into p from public.ai_model_prices where model = chosen_model;
  if p.model is null then raise exception 'Configure model pricing before generating content'; end if;
  reservation = ceil((prompt_tokens * p.input_per_million_usd + maximum_output_tokens * p.output_per_million_usd)
    / 1000000 * 100000000 + case when operation_name='search' then 5 * p.search_per_thousand_usd * 100000 else 0 end) / 100000000;
  select coalesce(sum(case when status in ('reserved','uncertain') then reserved_cost_usd else estimated_cost_usd end),0),
    coalesce(sum(case when website_id = w.id then case when status in ('reserved','uncertain') then reserved_cost_usd else estimated_cost_usd end else 0 end),0)
    into network_spend, site_spend from public.ai_usage
    where created_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC' or status in ('reserved','uncertain');
  if site_spend + reservation > w.monthly_ai_budget_usd then raise exception 'Website AI budget would be exceeded'; end if;
  if n.monthly_ai_budget_usd is not null and network_spend + reservation > n.monthly_ai_budget_usd then raise exception 'Network AI budget would be exceeded'; end if;
  return query insert into public.ai_usage (website_id,model,operation,input_hash,reserved_cost_usd,input_per_million_usd,output_per_million_usd,search_per_thousand_usd)
    values (w.id,p.model,operation_name,prompt_hash,reservation,p.input_per_million_usd,p.output_per_million_usd,p.search_per_thousand_usd) returning *;
end;
$$;

-- Batch URL-only lookups without stuffing long variant URLs into a REST query string.
create function public.used_image_urls(candidates text[]) returns setof text
language sql stable set search_path='' as $$
  select distinct u from unnest(candidates) u where exists(
    select from public.article_images where role='featured' and image_identity='url:'||u
  );
$$;
revoke all on function public.used_image_urls(text[]) from public,anon,authenticated;
grant execute on function public.used_image_urls(text[]) to service_role;

-- Retain provider identity, original hash and the article version on explicit rejection.
create or replace function public.reject_article_featured_image(target_website uuid, target_article uuid,
  target_image uuid, expected_update timestamptz, visual_hashes jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare removed public.article_images; queued uuid; article_version integer;
begin
  select version into article_version from public.articles where id = target_article and website_id = target_website
    and origin = 'automated' and status in ('draft','in_review','rejected') and not private
    and wp_post_id is null and published_at is null for update;
  if not found then raise exception 'This article is no longer eligible for image replacement.'; end if;
  delete from public.article_images where id = target_image and website_id = target_website
    and article_id = target_article and role = 'featured' and updated_at = expected_update
    and wp_media_id is null returning * into removed;
  if not found then raise exception 'The featured image changed. Reload and try again.'; end if;
  update public.jobs set step = 'reillustrate', status = 'queued', run_after = now(), attempt_count = 0,
    last_error = null, waiting_kind = null, waiting_reason = null, waiting_since = null,
    state = (state - array['image_search','image_fallback','pending_illustration','illustration_retry','replace_featured','featured_visual','images'])
      || jsonb_build_object('image_version',article_version,'rejected_images', coalesce(state->'rejected_images','[]'::jsonb)
        || jsonb_build_array(jsonb_build_object('identity', removed.image_identity,
          'asset',removed.provider_asset,'originalIdentity',(select original_identity from public.image_provenance
            where storage_path=removed.storage_path and website_id=target_website and article_id=target_article), 'hashes', visual_hashes)))
    where article_id = target_article and website_id = target_website and status = 'succeeded'
    returning id into queued;
  if queued is null then raise exception 'A check is already running or this article has no draft job.'; end if;
  return queued;
end;
$$;
