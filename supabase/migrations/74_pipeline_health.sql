-- One immutable record per released draft lease. No prompts, source text or provider responses.
create table public.pipeline_steps (
  id bigint generated always as identity primary key,
  website_id uuid not null references public.websites(id) on delete cascade,
  job_id uuid not null,
  recheck boolean not null,
  run_at timestamptz,
  step text not null,
  attempt integer,
  ready_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz not null,
  outcome text not null check (outcome in ('advanced','completed','retry','deferred','expired','failed','cancelled','verified')),
  reason text,
  source_issues text[]
);
create index pipeline_steps_job_idx on public.pipeline_steps(job_id, id desc);
create index pipeline_steps_time_idx on public.pipeline_steps(finished_at desc, website_id);
alter table public.pipeline_steps enable row level security;
create policy "pipeline: admin reads" on public.pipeline_steps for select to authenticated
  using ((select public.is_admin()));
revoke all on public.pipeline_steps from public, anon, authenticated;
grant select on public.pipeline_steps to authenticated;
grant select, insert on public.pipeline_steps to service_role;

create function public.pipeline_failure(message text) returns text
language sql immutable set search_path = '' as $$
  select case
    when message ilike 'No readable coverage%' or message ilike 'Re-check found no readable%' then 'No readable sources'
    when message ilike 'The story page was first published%' then 'Outdated story'
    when message ilike '%structured validation%' then 'Invalid AI response'
    when message ilike '%recovery attempts exhausted%' then 'Worker recovery exhausted'
    when message ~* '429|rate limit' then 'Rate limit'
    when message ~* 'timeout|timed out' then 'Timeout'
    when message ~* 'already has|duplicate' then 'Duplicate coverage'
    else 'Other failure' end
$$;
revoke all on function public.pipeline_failure(text) from public, anon, authenticated;
grant execute on function public.pipeline_failure(text) to service_role;

-- One collection error can describe several rejected sources.
create function public.pipeline_source_issues(message text) returns text[]
language sql immutable strict set search_path = '' as $$
  select array_remove(array[
    case when message ilike '%before this story%' then 'Older coverage' end,
    case when message ilike '%403%' then 'HTTP 403' end,
    case when message ilike '%robots%' then 'Robots exclusion' end,
    case when message ilike '%paywall%' then 'Paywall' end,
    case when message ilike '%section page%' then 'Section page' end
  ],null)
$$;
revoke all on function public.pipeline_source_issues(text) from public, anon, authenticated;
grant execute on function public.pipeline_source_issues(text) to service_role;

-- Backfill only known terminal events. Earlier attempts and successful rechecks had no completion log.
insert into public.pipeline_steps(website_id,job_id,recheck,run_at,step,finished_at,outcome,reason,source_issues)
select a.website_id,j.id,a.action='automation.recheck_failed',
  case when a.action='automation.draft_created' then j.created_at end,
  coalesce(a.details->>'step','create_article'),a.created_at,
  case when a.action='automation.draft_created' then 'completed' else 'failed' end,
  case when a.action<>'automation.draft_created' then public.pipeline_failure(a.details->>'error') end,
  case when a.details->>'step'='collect' then public.pipeline_source_issues(a.details->>'error') end
from public.audit_log a join public.jobs j on j.id::text=coalesce(a.details->>'job_id',a.entity_id)
  and j.website_id=a.website_id
where a.action in ('automation.draft_created','automation.draft_failed','automation.recheck_failed')
  and a.created_at>=now()-interval '30 days';

-- Only the latest verification timestamp survived. This sample excludes any subsequent image work.
insert into public.pipeline_steps(website_id,job_id,recheck,run_at,step,finished_at,outcome)
select j.website_id,j.id,true,r.requested,'reverify',(j.state->>'checked_at')::timestamptz,'verified'
from (
  select website_id,details->>'job_id' as job,max(created_at) as requested from public.audit_log
  where action='article.recheck_queued' and created_at>=now()-interval '30 days' group by 1,2
) r join public.jobs j on j.id::text=r.job and j.website_id=r.website_id
where j.status='succeeded' and j.last_error is null and j.state->>'checked_at' >=
  to_char(r.requested at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  and j.state->>'checked_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$';

-- A recheck reuses a successful job. Carry its own queue time across steps, including retries.
create function public.record_pipeline_step() returns trigger language plpgsql set search_path = '' as $$
declare
  previous public.pipeline_steps;
  result text;
  checking boolean := old.article_id is not null;
  stage text := old.step;
begin
  select * into previous from public.pipeline_steps where job_id=old.id order by id desc limit 1;
  result := case
    when new.status='running' then 'expired'
    when new.status='cancelled' then 'cancelled'
    when new.status='failed' or (new.status='succeeded' and new.last_error is not null) then 'failed'
    when new.status='succeeded' then 'completed'
    when new.waiting_kind is not null then 'deferred'
    when new.last_error is not null then 'retry'
    else 'advanced' end;
  if old.step='collect' and not coalesce((old.state->>'searched')::boolean,false) then stage := 'search'; end if;
  insert into public.pipeline_steps(website_id,job_id,recheck,run_at,step,attempt,ready_at,started_at,finished_at,outcome,reason,source_issues)
  values (old.website_id,old.id,checking,
    case when previous.recheck=checking and previous.outcome in ('advanced','expired','retry','deferred')
      then previous.run_at when checking or previous.id is not null then old.run_after else old.created_at end,
    stage,old.attempt_count,old.run_after,old.updated_at,new.updated_at,result,
    case when result in ('retry','failed') then public.pipeline_failure(new.last_error)
      when result='deferred' then new.waiting_kind end,
    case when result='failed' and stage='collect' then public.pipeline_source_issues(new.last_error) end);
  return new;
exception when others then
  -- Observability must never roll back a worker's completed article or recovery.
  raise warning 'Pipeline recording failed for % (%)', old.id, sqlstate;
  return new;
end;
$$;
revoke all on function public.record_pipeline_step() from public, anon, authenticated;
create trigger pipeline_step_finished after update on public.jobs for each row
  when (old.status='running' and (new.status<>'running' or new.locked_by is distinct from old.locked_by))
  execute function public.record_pipeline_step();

-- The selected UTC days include today. Aggregate on the server so the API row limit cannot truncate the report.
create function public.pipeline_health(days integer, site uuid default null)
returns jsonb language plpgsql stable security invoker set search_path = '' set timezone = 'UTC' as $$
declare since timestamptz := current_date - (days-1);
begin
  if not public.is_admin() then raise exception 'Administrator required' using errcode='42501'; end if;
  if days is null or days not in (1,7,30) then raise exception 'Invalid period'; end if;
  return (
    with sites as (
      select id,name,automation_paused or automation_mode='off' as paused,daily_quota
      from public.websites where archived_at is null and (site is null or id=site)
    ), steps as (
      select p.*,extract(epoch from finished_at-started_at) as work,
        greatest(0,extract(epoch from started_at-ready_at)) as wait
      from public.pipeline_steps p join sites s on s.id=p.website_id where p.finished_at>=since
    ), calls as (
      select u.operation,u.status,u.job_id,u.created_at,u.completed_at,u.model,
        extract(epoch from u.completed_at-u.created_at) as elapsed,u.estimated_cost_usd
      from public.ai_usage u join sites s on s.id=u.website_id where u.created_at>=since
    ), articles as (
      select a.status,a.created_at,a.approved_at,a.published_at,a.website_id
      from public.articles a join sites s on s.id=a.website_id
      where a.origin='automated' and (a.status in ('in_review','approved') or a.approved_at>=since or a.published_at>=since)
    ), slots as (
      select status,note,slot_at from public.publish_slots p join sites s on s.id=p.website_id
      where slot_at>=since and slot_at<=now()
    ), daily as (
      select finished_at::date as day,
        count(*) filter(where not recheck and outcome='completed') as drafts,
        count(*) filter(where not recheck and outcome='failed') as failed,
        count(*) filter(where recheck and outcome='completed') as rechecked,
        count(*) filter(where recheck and outcome='failed') as recheck_failed,
        count(started_at) as attempts,
        count(started_at) filter(where not recheck and outcome='completed') as measured,
        count(*) filter(where outcome='retry') as retries,
        count(*) filter(where outcome='expired') as expired
      from steps group by 1
    ), timings as (
      select case when recheck then 'Recheck' else 'Draft generation' end as label,
        extract(epoch from finished_at-run_at) as seconds
      from steps where outcome='completed' and run_at<=finished_at
      union all
      select 'Earlier rechecks to verification',extract(epoch from finished_at-run_at)
      from steps where outcome='verified'
      union all
      select 'Editorial approval',extract(epoch from approved_at-created_at)
      from articles where approved_at>=since and approved_at>=created_at
      union all
      select 'First AI call',extract(epoch from min(u.created_at)-p.run_at)
      from steps p join public.ai_usage u on u.job_id=p.job_id and u.website_id=p.website_id
        and u.created_at between p.run_at and p.finished_at
      where not p.recheck and p.outcome='completed' group by p.id,p.run_at
      union all
      select 'AI time per draft',sum(extract(epoch from u.completed_at-u.created_at))
      from steps p join public.ai_usage u on u.job_id=p.job_id and u.website_id=p.website_id
        and u.created_at>=p.run_at and u.completed_at<=p.finished_at and u.status='completed'
      where not p.recheck and p.outcome='completed' group by p.id
    ), live as (
      select j.id,s.name,j.step,j.article_id is not null as recheck,j.run_after,j.locked_until,j.status,
        j.waiting_since,j.updated_at,
        case when s.paused or n.automation_paused then 'paused'
          when j.article_id is null and c.status<>'selected' then 'unselected'
          else j.waiting_kind end as blocked
      from public.jobs j join sites s on s.id=j.website_id join public.story_candidates c on c.id=j.story_id
        cross join public.network_settings n
      where j.status in ('queued','running')
    )
    select jsonb_build_object(
      'now',now(), 'since',since,
      'sites',(select count(*) from sites),
      'target',(select coalesce(sum(daily_quota),0) from sites where not paused),
      'paused',(select automation_paused from public.network_settings),
      'lastDraft',(select max(finished_at) from public.pipeline_steps p join sites s on s.id=p.website_id
        where outcome='completed' and not recheck),
      'lastProgress',(select max(finished_at) from public.pipeline_steps p join sites s on s.id=p.website_id
        where outcome in ('advanced','completed','failed')),
      'queue',(select row_to_json(q) from (
        select count(*) filter(where status='running') as running,
          count(*) filter(where status='running' and locked_until<=now()) as expired,
          count(*) filter(where status='queued' and blocked='budget') as budget,
          count(*) filter(where status='queued' and blocked='paused') as paused,
          count(*) filter(where status='queued' and blocked='unselected') as unselected,
          count(*) filter(where status='queued' and blocked is null and run_after>now()) as delayed,
          count(*) filter(where status='queued' and blocked is null and run_after<=now()) as ready,
          count(*) filter(where recheck) as rechecks,
          min(run_after) filter(where status='queued' and blocked is null and run_after<=now()) as oldest
        from live) q),
      'attention',(select jsonb_agg(item) from (
        select id,name,step,case when status='running' and locked_until<=now() then 'expired lease'
          when status='running' then 'running' when blocked is not null then blocked
          when run_after>now() then 'delayed' else 'ready' end as state,
          case when status='running' then updated_at else coalesce(waiting_since,run_after) end as since
        from live order by (status='running') desc,since,id limit 6) item),
      'editorial',(select row_to_json(e) from (
        select count(*) filter(where status='in_review') as review,
          count(*) filter(where status='in_review' and created_at<now()-interval '24 hours') as aged,
          count(*) filter(where status='approved') as approved,
          count(distinct website_id) filter(where status='approved') as stocked,
          count(*) filter(where approved_at>=since) as approvals
        from articles) e),
      'budget',(select row_to_json(b) from (
        select (select monthly_ai_budget_usd from public.network_settings) as cap,
          coalesce(sum(estimated_cost_usd) filter(where status not in ('reserved','uncertain') and created_at>=date_trunc('month',now())),0) as spent,
          coalesce(sum(reserved_cost_usd) filter(where status in ('reserved','uncertain')),0) as held,
          count(*) filter(where status in ('reserved','uncertain')) as unsettled,
          count(*) filter(where status in ('reserved','uncertain') and created_at<now()-interval '10 minutes') as overdue
        from public.ai_usage where created_at>=date_trunc('month',now()) or status in ('reserved','uncertain')) b),
      'events',(select row_to_json(ev) from (
        select count(*) filter(where action='automation.story_stale') as stale,
          count(*) filter(where action='article.recheck_queued') as requested
        from public.audit_log a join sites s on s.id=a.website_id where a.created_at>=since) ev),
      'queued',(select count(*) from public.jobs j join sites s on s.id=j.website_id where j.created_at>=since),
      'daily',(select jsonb_agg(d order by d.day) from (
        select g::date as day, drafts, failed, rechecked, recheck_failed, attempts, measured, retries, expired,
          (select count(*) from articles where published_at::date=g::date) as published
        from generate_series(since,now(),interval '1 day') g left join daily on daily.day=g::date) d),
      'slots',(select row_to_json(sl) from (
        select count(*) as total,count(*) filter(where status='skipped') as skipped,
          count(*) filter(where status='published') as filled,count(*) filter(where status='failed') as failed,
          count(*) filter(where status='skipped' and note='No approved automated article was ready') as empty
        from slots) sl),
      'timings',(select jsonb_agg(t) from (
        select label,count(*) as samples,percentile_disc(array[0.5,0.95]) within group(order by seconds) as duration
        from timings where seconds>=0 group by label) t),
      'operations',(select jsonb_agg(o) from (
        select operation,model,count(*) as calls,count(*) filter(where status='completed') as samples,
          count(*) filter(where status='failed') as failed,
          count(*) filter(where status in ('uncertain','reserved')) as open,
          sum(estimated_cost_usd) as cost,
          percentile_disc(array[0.5,0.95]) within group(order by elapsed) filter(where status='completed') as duration
        from calls group by operation,model order by cost desc) o),
      'stages',(select jsonb_agg(st) from (
        select step,count(*) as attempts,count(*) filter(where outcome='retry') as retries,
          count(*) filter(where outcome='deferred') as deferred,
          percentile_disc(array[0.5,0.95]) within group(order by wait) as queue,
          percentile_disc(array[0.5,0.95]) within group(order by work)
            filter(where outcome not in ('expired','cancelled') and reason is distinct from 'Worker recovery exhausted') as duration
        from steps where started_at is not null group by step order by sum(wait) desc) st),
      'sourceIssues',(select jsonb_agg(x) from (
        select issue,count(*) as total from steps cross join lateral unnest(source_issues) issue
        group by issue order by count(*) desc) x),
      'failures',(select jsonb_agg(f) from (
        select step,reason,recheck,count(*) as total,(array_agg(job_id order by finished_at desc))[1] as latest
        from steps where outcome='failed' group by step,reason,recheck order by count(*) desc) f)
    )
  );
end;
$$;
revoke all on function public.pipeline_health(integer,uuid) from public, anon;
grant execute on function public.pipeline_health(integer,uuid) to authenticated;
