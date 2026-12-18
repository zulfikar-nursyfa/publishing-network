-- Staging uses the regular approval, scheduling and publishing controls.
-- Preserve the internal marker and inventory for replacement before launch.
drop trigger articles_block_internal_image on public.articles;
drop function public.block_internal_image_release();

create or replace function public.apply_image_provenance() returns trigger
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
  return new;
end $$;

alter table public.websites
  add column image_search_rounds smallint not null default 1 check (image_search_rounds between 0 and 2),
  add column image_budget_usd numeric(8,2) not null default 0.05 check (image_budget_usd between 0 and 100000),
  add column monthly_image_budget_usd numeric(8,2) check (monthly_image_budget_usd between 0 and 100000);

-- One attempt spans multiple leases, retries, a draft creation race and any illustration fallback.
-- A new explicit repair of a finished job starts a fresh attempt.
alter table public.jobs add column image_request_id uuid not null default gen_random_uuid();
create function public.renew_image_request() returns trigger language plpgsql set search_path='' as $$
begin
  new.image_request_id := gen_random_uuid();
  return new;
end $$;
revoke all on function public.renew_image_request() from public, anon, authenticated;
create trigger jobs_renew_image_request before update of status on public.jobs for each row
  when (old.status='succeeded' and new.status='queued') execute function public.renew_image_request();

alter table public.ai_usage add column image_request_id uuid;
create index ai_usage_image_request on public.ai_usage(website_id,image_request_id,created_at)
  where image_request_id is not null;

-- Current UTC month plus outstanding reservations, including timed-out requests.
create view public.website_image_spend with (security_invoker=true) as
  select website_id, sum(case when status in ('reserved','uncertain') then reserved_cost_usd
    else estimated_cost_usd end) as spend_usd
  from public.ai_usage where image_request_id is not null and
    (created_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'
     or status in ('reserved','uncertain')) group by website_id;
revoke all on public.website_image_spend from public,anon;
grant select on public.website_image_spend to authenticated,service_role;

-- Serialize reservations with both existing AI budget functions and settlement.
-- Reuse their checks for leases, automation controls and overall website/network limits.
create function public.reserve_image_ai_call(
  target_website uuid, target_job uuid, worker uuid, editor_request uuid, chosen_model text,
  operation_name text, prompt_hash text, prompt_tokens integer, maximum_output_tokens integer
) returns setof public.ai_usage language plpgsql security definer set search_path='' as $$
declare
  w public.websites; p public.ai_model_prices; attempt uuid; entry public.ai_usage;
  cost numeric; spent numeric; month_spent numeric; searches integer;
  allowance integer := case when operation_name='search' then 5 else 0 end;
begin
  if not public.is_system_request() then raise exception 'Service only'; end if;
  if operation_name not in ('screen','illustrate','search') or prompt_tokens not between 0 and 32000
     or maximum_output_tokens not between 1 and 8192 then raise exception 'Invalid image call'; end if;
  perform pg_advisory_xact_lock(210021);
  if target_job is not null then
    select image_request_id into attempt from public.jobs
      where id=target_job and website_id=target_website and step in ('illustrate','reillustrate')
        and status='running' and locked_by=worker and locked_until>now() for update;
    if not found then raise exception 'Draft lease lost'; end if;
  else
    if editor_request is null or worker is not null then raise exception 'Missing image request'; end if;
    attempt := editor_request;
  end if;
  select * into w from public.websites where id=target_website for share;
  if not found or w.archived_at is not null then raise exception 'Website unavailable'; end if;
  select * into p from public.ai_model_prices where model=chosen_model for share;
  if not found then raise exception 'Configure model pricing before generating content'; end if;
  cost := ceil(((prompt_tokens*p.input_per_million_usd + maximum_output_tokens*p.output_per_million_usd)
    /1000000 + allowance*p.search_per_thousand_usd/1000)*100000000)/100000000;
  select coalesce(sum(case when status in ('reserved','uncertain') then reserved_cost_usd
    else estimated_cost_usd end),0),count(*) filter(where operation='search' and status<>'failed')
    into spent, searches from public.ai_usage where website_id=target_website and image_request_id=attempt;
  if operation_name='search' and searches>=w.image_search_rounds then
    raise exception using errcode='PN006', message='Image search round limit reached.';
  end if;
  if w.monthly_image_budget_usd is not null then
    select spend_usd into month_spent from public.website_image_spend where website_id=target_website;
    if w.monthly_image_budget_usd=0 or coalesce(month_spent,0)+cost>w.monthly_image_budget_usd then
      raise exception using errcode='PN005', message='Monthly image AI limit reached for this website.';
    end if;
  end if;
  if w.image_budget_usd=0 or spent+cost>w.image_budget_usd then
    raise exception using errcode='PN004', message='Per-image AI limit reached.';
  end if;
  if target_job is not null then
    select * into entry from public.reserve_ai_call(target_job,worker,chosen_model,operation_name,
      prompt_hash,prompt_tokens,maximum_output_tokens,allowance);
  else
    select * into entry from public.reserve_editor_ai_call(target_website,chosen_model,operation_name,
      prompt_hash,prompt_tokens,maximum_output_tokens);
  end if;
  if entry.id is null or entry.reserved_cost_usd<>cost then raise exception 'Image reservation mismatch'; end if;
  return query update public.ai_usage set image_request_id=attempt where id=entry.id returning *;
end $$;
revoke all on function public.reserve_image_ai_call(uuid,uuid,uuid,uuid,text,text,text,integer,integer)
  from public, anon, authenticated;
grant execute on function public.reserve_image_ai_call(uuid,uuid,uuid,uuid,text,text,text,integer,integer)
  to service_role;
