-- Disposable database with migrations through 74. The same job survives both kinds of recheck.
begin;
insert into auth.users (id,email) values
  ('00000000-0000-4000-8000-000000000741','admin74@test.invalid'),
  ('00000000-0000-4000-8000-000000000742','editor74@test.invalid');
update public.profiles set role='admin' where id='00000000-0000-4000-8000-000000000741';
insert into public.websites(id,name,slug,domain,automation_paused,publish_times,daily_quota) values
  ('10000000-0000-4000-8000-000000000741','Pipeline test','pipeline-test','pipeline.test',false,'{09:00}',1),
  ('10000000-0000-4000-8000-000000000742','Other','pipeline-other','other.test',true,'{}',0);
insert into public.story_candidates(id,website_id,url,title,fingerprint,status)
values ('20000000-0000-4000-8000-000000000741','10000000-0000-4000-8000-000000000741','https://pipeline.test/news','Story','story','selected');
insert into public.articles(id,website_id,title,origin,status)
values ('30000000-0000-4000-8000-000000000741','10000000-0000-4000-8000-000000000741','Story','automated','in_review');
insert into public.jobs(id,website_id,story_id,created_at,run_after)
values ('40000000-0000-4000-8000-000000000741','10000000-0000-4000-8000-000000000741','20000000-0000-4000-8000-000000000741',now()-interval '3 hours',now()-interval '2 hours');
insert into public.ai_usage(website_id,job_id,operation,model,status,input_hash,reserved_cost_usd,estimated_cost_usd,
  input_per_million_usd,output_per_million_usd,created_at,completed_at)
select '10000000-0000-4000-8000-000000000741','40000000-0000-4000-8000-000000000741','draft','test','completed',
  n::text,0,0.01,0,0,now()-interval '1 hour',now()-interval '59 minutes 59 seconds'
from generate_series(1,1001) n;
insert into public.publish_slots(website_id,slot_at,status,note)
values ('10000000-0000-4000-8000-000000000741',now(),'skipped','No approved automated article was ready');
set local role service_role;
do $$
declare job uuid := '40000000-0000-4000-8000-000000000741';
begin
  update public.jobs set status='running',locked_by=gen_random_uuid(),attempt_count=1 where id=job;
  update public.jobs set status='queued',locked_by=null,last_error='timeout' where id=job;
  update public.jobs set status='running',locked_by=gen_random_uuid(),attempt_count=2 where id=job;
  update public.jobs set status='queued',step='create_article',last_error=null,locked_by=null where id=job;
  update public.jobs set status='running',locked_by=gen_random_uuid(),attempt_count=1 where id=job;
  update public.jobs set status='succeeded',article_id='30000000-0000-4000-8000-000000000741',locked_by=null where id=job;
  update public.jobs set status='running',step='recollect',run_after=now()-interval '2 minutes',locked_by=gen_random_uuid() where id=job;
  update public.jobs set status='queued',step='reverify',run_after=now(),locked_by=null where id=job;
  update public.jobs set status='running',locked_by=gen_random_uuid() where id=job;
  update public.jobs set status='succeeded',step='create_article',locked_by=null where id=job;
  update public.jobs set status='running',step='recollect',run_after=now(),locked_by=gen_random_uuid() where id=job;
  update public.jobs set status='succeeded',step='create_article',locked_by=null,last_error='Re-check found no readable source pages' where id=job;
  update public.jobs set status='queued',step='recollect',waiting_kind='budget',waiting_reason='Budget exhausted',
    waiting_since=now(),run_after=now()+interval '5 minutes' where id=job;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000741',true);
do $$
declare report jsonb := public.pipeline_health(7,'10000000-0000-4000-8000-000000000741');
begin
  assert report->>'sites'='1' and report->>'target'='1';
  assert report#>>'{queue,budget}'='1' and report#>>'{queue,delayed}'='0';
  assert report#>>'{attention,0,state}'='budget';
  assert report#>>'{operations,0,calls}'='1001' and report#>>'{slots,empty}'='1';
  assert report->'timings' @> '[{"label":"AI time per draft","duration":[1001,1001]}]';
  assert report#>>'{daily,6,drafts}'='1' and report#>>'{daily,6,retries}'='1';
  assert report#>>'{daily,6,rechecked}'='1' and report#>>'{daily,6,recheck_failed}'='1';
  assert report#>>'{failures,0,reason}'='No readable sources';
  assert report->'timings' @> '[{"label":"Recheck","duration":[120,120]}]';
  assert report->'timings' @> '[{"label":"Draft generation","duration":[10800,10800]}]';
  assert public.pipeline_health(1,'10000000-0000-4000-8000-000000000742')->'timings'='null';
  assert not has_function_privilege('anon','public.pipeline_health(integer,uuid)','execute');
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000742',true);
do $$
begin
  assert not exists(select from public.pipeline_steps);
  begin
    perform public.pipeline_health(7);
    raise exception 'Editor saw network report';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
