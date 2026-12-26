-- Disposable database after migration 86.
begin;
insert into auth.users(id,email) values
  ('00000000-0000-4000-8000-000000000841','editor@test.invalid'),
  ('00000000-0000-4000-8000-000000000842','admin@test.invalid'),
  ('00000000-0000-4000-8000-000000000843','super@test.invalid');
update public.profiles set role='admin' where id='00000000-0000-4000-8000-000000000842';
update public.profiles set role='superadmin' where id='00000000-0000-4000-8000-000000000843';
insert into public.websites(id,name,slug,domain) values
  ('10000000-0000-4000-8000-000000000841','Email test','email-test','email.test');
insert into public.website_members(website_id,user_id) values
  ('10000000-0000-4000-8000-000000000841','00000000-0000-4000-8000-000000000841');
insert into public.email_campaigns(website_id,subject,body,recipients,status,scheduled_for,due_at,expires_at)
select case when t > now() then '10000000-0000-4000-8000-000000000841'::uuid end,
  'Greeting','Hello','[{"name":"Nora","email":"nora@test.invalid"}]',
  'scheduled',t,t,t+interval '1 hour' from (values(now()),(now()+interval '1 hour')) as slots(t);
update public.email_campaigns set language='ar' where website_id is null;

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000841',true);
do $$ begin
  assert not exists(select from public.email_campaigns), 'Editors must not see recipients even on their own website';
  assert not has_function_privilege('authenticated','public.claim_email_campaign(uuid)','execute');
  assert not has_table_privilege('authenticated','public.email_campaigns','insert,update,delete');
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000842',true);
do $$ begin assert (select count(*) from public.email_campaigns)=2; end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000843',true);
do $$ begin assert (select count(*) from public.email_campaigns)=2; end $$;
reset role;

set local role service_role;
do $$
declare job public.email_campaigns; next_job public.email_campaigns;
begin
  select * into strict job from public.claim_email_campaign();
  assert job.website_id is null and job.last_error is null, 'A campaign without a website must be claimable';
  assert job.language='ar', 'The worker must receive the selected language';
  assert job.status='sending' and job.lease is not null and job.recipient_count=1;
  assert not exists(select from public.claim_email_campaign()), 'No overlap or early delivery';
  update public.email_campaigns set due_at=now()-interval '1 second' where id=job.id;
  select * into strict next_job from public.claim_email_campaign(job.id);
  assert job.lease<>next_job.lease and next_job.attempts=2;
  update public.email_campaigns set status='cancelled',lease=null,due_at=null where id=job.id and lease=job.lease;
  assert not found, 'Stale write must be rejected';
  update public.email_campaigns set status='accepted',accepted_count=1,lease=null,due_at=null where id=job.id;
  assert not exists(select from public.claim_email_campaign(job.id));
end $$;
rollback;
