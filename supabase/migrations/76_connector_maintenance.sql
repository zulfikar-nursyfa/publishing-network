-- A single durable work item per site. Manual requests and the scheduler share the same lease.
create table public.connector_maintenance (
  website_id uuid primary key references public.websites(id) on delete cascade,
  state text not null default 'unchecked'
    check (state in ('unchecked','queued','running','current','available','manual','updated','failed')),
  operation text not null default 'update' check (operation in ('check','update')),
  requested_by uuid references public.profiles(id) on delete set null,
  requested_at timestamptz,
  due_at timestamptz not null default now(),
  lease uuid,
  checked_at timestamptz,
  updated_at timestamptz,
  message text,
  constraint connector_running_lease check ((state='running') = (lease is not null))
);
alter table public.connector_maintenance enable row level security;
create policy "connector maintenance: admins read" on public.connector_maintenance
  for select to authenticated using ((select public.is_admin()));
revoke all on public.connector_maintenance from anon, authenticated;
grant select on public.connector_maintenance to authenticated;
grant all on public.connector_maintenance to service_role;

-- Only the server action (after requireAdmin) can enqueue work. Null target means all connected sites.
create function public.queue_connector_maintenance(task text, actor uuid, target uuid default null)
returns integer language plpgsql set search_path = '' as $$
declare n integer;
begin
  if task not in ('check','update') or actor is null then raise exception 'Invalid request'; end if;
  insert into public.connector_maintenance as m (website_id, state, operation, requested_by, requested_at)
    select id,'queued',task,actor,now() from public.websites
    where archived_at is null and nullif(wp_base_url,'') is not null and (target is null or id=target)
    order by id
  on conflict (website_id) do update set
    state='queued', operation=task, requested_by=actor, requested_at=now(), due_at=now(), lease=null, message=null
    where m.state not in ('queued','running') or (m.state='running' and m.due_at<=now());
  get diagnostics n = row_count;
  return n;
end;
$$;

create function public.claim_connector_maintenance(scheduled boolean, batch_size integer default 4)
returns setof public.connector_maintenance language plpgsql set search_path = '' as $$
begin
  if scheduled then
    insert into public.connector_maintenance(website_id)
      select id from public.websites where archived_at is null and nullif(wp_base_url,'') is not null
      order by id on conflict do nothing;
  end if;
  return query
    with candidates as (
      select m.website_id from public.connector_maintenance m join public.websites w on w.id=m.website_id
      where w.archived_at is null and nullif(w.wp_base_url,'') is not null and m.due_at<=now()
        and (scheduled or m.state='queued')
      order by (m.state='queued') desc, m.due_at, m.website_id
      limit greatest(1,least(batch_size,8)) for update of m skip locked
    )
    update public.connector_maintenance m set
      lease=gen_random_uuid(), state='running', due_at=now()+interval '6 minutes', message=null,
      operation=case when m.state in ('queued','running') then m.operation else 'update' end,
      requested_by=case when m.state in ('queued','running') then m.requested_by else null end,
      requested_at=case when m.state in ('queued','running') then m.requested_at else null end
    from candidates c where m.website_id=c.website_id returning m.*;
end;
$$;

-- A stale worker must never overwrite a newer check. Preserve the last known version on a failed read.
create function public.finish_connector_maintenance(site uuid, claim uuid, result text, installed text, detail text)
returns boolean language plpgsql set search_path = '' as $$
begin
  if result not in ('current','available','manual','updated','failed') then raise exception 'Invalid result'; end if;
  update public.connector_maintenance set
    state=result, lease=null, checked_at=now(), message=left(detail,300),
    updated_at=case when result='updated' then now() else updated_at end,
    due_at=now()+case when result='failed' then interval '1 hour' else interval '12 hours' end
  where website_id=site and lease=claim;
  if not found then return false; end if;
  if installed is not null then
    -- Remove only the obsolete version warning from Test connection, preserving other diagnostics.
    update public.websites set wp_plugin_version=installed,
      wp_connection_error=case when result in ('current','updated') and wp_connection_status='ok' then
        nullif(regexp_replace(wp_connection_error,
          '^Connector plugin [0-9.]+ is older than [0-9.]+; update it[.] ?', ''), '')
        else wp_connection_error end
    where id=site and wp_plugin_version is distinct from installed;
  end if;
  return true;
end;
$$;
revoke all on function public.queue_connector_maintenance(text,uuid,uuid),
  public.claim_connector_maintenance(boolean,integer),
  public.finish_connector_maintenance(uuid,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.queue_connector_maintenance(text,uuid,uuid),
  public.claim_connector_maintenance(boolean,integer),
  public.finish_connector_maintenance(uuid,uuid,text,text,text) to service_role;
