-- Run against a disposable database through migration 76.
begin;
insert into auth.users(id,email) values ('00000000-0000-4000-8000-000000000761','admin76@test.invalid'),
  ('00000000-0000-4000-8000-000000000762','editor76@test.invalid');
update public.profiles set role='admin' where id='00000000-0000-4000-8000-000000000761';
update public.profiles set role='editor' where id='00000000-0000-4000-8000-000000000762';
insert into public.websites(name,slug,domain,wp_base_url,wp_username,archived_at)
select 'Site '||n,'site-'||n,'example'||n||'.test','https://example'||n||'.test','editor',
  case when n=61 then now() end from generate_series(1,61) n;
insert into public.websites(name,slug,domain) values ('Offline','offline','offline.test');

set local role service_role;
do $$
declare
  actor uuid := '00000000-0000-4000-8000-000000000761';
  job public.connector_maintenance;
  retry public.connector_maintenance;
begin
  assert public.queue_connector_maintenance('check',actor)=60, 'Incorrect site scope';
  assert public.queue_connector_maintenance('update',actor)=0, 'Replaced pending checks';
  select * into job from public.claim_connector_maintenance(false,1);
  assert job.operation='check' and job.state='running', 'Check became an update';
  assert public.queue_connector_maintenance('update',actor,job.website_id)=0, 'Duplicate claim';
  assert (select count(*) from public.claim_connector_maintenance(true,4))=4, 'Batch size';
  update public.connector_maintenance set due_at=now()-interval '1 minute' where website_id=job.website_id;
  -- Finish other queued jobs so the scheduler can pick up the expired lease.
  update public.connector_maintenance set state='current',due_at=now()+interval '12 hours' where state='queued';
  select * into retry from public.claim_connector_maintenance(true,1);
  assert retry.website_id=job.website_id and retry.lease<>job.lease and retry.operation='check', 'Retry lost check';
  assert not public.finish_connector_maintenance(job.website_id,job.lease,'failed',null,null), 'Stale result accepted';
  assert public.finish_connector_maintenance(retry.website_id,retry.lease,'available','2.4.0',null);
  assert public.queue_connector_maintenance('update',actor,job.website_id)=1;
  select * into job from public.claim_connector_maintenance(false,1);
  assert job.operation='update';
  update public.websites set wp_connection_status='ok',
    wp_connection_error='Connector plugin 2.4.0 is older than 2.5.0; update it. Another warning.'
    where id=job.website_id;
  assert public.finish_connector_maintenance(job.website_id,job.lease,'updated','2.5.0',null);
  assert (select wp_connection_error='Another warning.' from public.websites where id=job.website_id);
  assert (select wp_plugin_version='2.5.0' from public.websites where id=job.website_id);
  assert (select updated_at=now() and due_at=now()+interval '12 hours' from public.connector_maintenance where website_id=job.website_id);
  update public.connector_maintenance set due_at=now() where website_id=job.website_id;
  assert not exists(select from public.claim_connector_maintenance(false,4)), 'User job claimed scheduled work';
  select * into job from public.claim_connector_maintenance(true,1);
  assert job.operation='update' and job.requested_by is null;
  assert public.finish_connector_maintenance(job.website_id,job.lease,'failed',null,'Offline');
  assert (select wp_plugin_version='2.5.0' from public.websites where id=job.website_id);
  assert (select due_at=now()+interval '1 hour' from public.connector_maintenance where website_id=job.website_id);
end;
$$;
set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000000762';
do $$
begin
  assert not exists(select from public.connector_maintenance), 'Editor can see maintenance';
  begin
    perform public.claim_connector_maintenance(true,1);
    raise exception 'Editor claimed a job';
  exception when insufficient_privilege then null; end;
end;
$$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000000761';
do $$
begin
  assert (select count(*) from public.connector_maintenance)=60, 'Admin visibility';
  begin
    update public.connector_maintenance set state='failed';
    raise exception 'Direct client write accepted';
  exception when insufficient_privilege then null; end;
end;
$$;
rollback;
