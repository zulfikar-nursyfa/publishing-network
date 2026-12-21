-- Flash-Lite 2.5 charges once per grounded prompt even if it issues several queries.
-- Keep the existing five-query reservation for other models and older workers.
create function public.image_search_units(model_name text, operation_name text)
returns integer language sql immutable set search_path='' as $$
  select case when operation_name <> 'search' then 0
    when model_name = 'gemini-2.5-flash-lite' then 1 else 5 end;
$$;
revoke all on function public.image_search_units(text,text) from public, anon, authenticated;

-- Keep both the editor ledger and the image sublimit on the same billing unit.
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
    / 1000000 * 100000000 + public.image_search_units(chosen_model,operation_name) * p.search_per_thousand_usd * 100000) / 100000000;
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

create or replace function public.reserve_image_ai_call(
  target_website uuid, target_job uuid, worker uuid, editor_request uuid, chosen_model text,
  operation_name text, prompt_hash text, prompt_tokens integer, maximum_output_tokens integer
) returns setof public.ai_usage language plpgsql security definer set search_path='' as $$
declare
  w public.websites; p public.ai_model_prices; attempt uuid; entry public.ai_usage;
  cost numeric; spent numeric; month_spent numeric; searches integer;
  allowance integer := public.image_search_units(chosen_model,operation_name);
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
