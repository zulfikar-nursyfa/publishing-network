-- Disposable database through 83. Prices give exact one-cent reservations per 1000 tokens.
begin;
insert into public.ai_model_prices(model,input_per_million_usd,output_per_million_usd,search_per_thousand_usd)
values('gemini-cost-test',10,10,14);
update public.network_settings set automation_paused=false,monthly_ai_budget_usd=100;
insert into public.websites(id,name,slug,domain,automation_mode,automation_paused,monthly_ai_budget_usd)
values ('10000000-0000-4000-8000-000000000082','Budget','budget82','budget82.test','review',false,10),
       ('20000000-0000-4000-8000-000000000082','Other','other82','other82.test','review',false,10);
set local role service_role;
do $$
declare
  site uuid:='10000000-0000-4000-8000-000000000082'; other_site uuid:='20000000-0000-4000-8000-000000000082';
  model text:='gemini-cost-test'; editor uuid:=gen_random_uuid(); worker uuid:=gen_random_uuid();
  story uuid; job uuid; attempt uuid; entry public.ai_usage; prior uuid;
begin
  assert not has_function_privilege('authenticated','public.reserve_image_ai_call(uuid,uuid,uuid,uuid,text,text,text,integer,integer)','EXECUTE');
  assert (select image_budget_usd=.05 and monthly_image_budget_usd is null and image_search_rounds=1 from public.websites where id=site);
  insert into public.story_candidates(website_id,title,url,status,fingerprint)
    values(site,'Budget case','https://budget82.test/article','selected','image-budgets') returning id into story;
  insert into public.jobs(website_id,story_id,status,step,locked_by,locked_until)
    values(site,story,'running','illustrate',worker,now()+interval '2 minutes') returning id,image_request_id into job,attempt;
  begin
    perform public.reserve_image_ai_call(other_site,job,worker,null,model,'screen','mismatch',0,1000);
    raise exception 'Cross-site reservation accepted';
  exception when raise_exception then assert sqlerrm='Draft lease lost'; end;
  select * into entry from public.reserve_image_ai_call(site,job,worker,null,model,'screen','brief',0,3000);
  assert entry.image_request_id=attempt and entry.reserved_cost_usd=.03;
  begin
    perform public.reserve_image_ai_call(site,job,worker,null,model,'screen','another',0,3000);
    raise exception 'Double reservation accepted';
  exception when sqlstate 'PN004' then null; end;
  perform public.settle_ai_call(entry.id,'completed',0,1000,null,null,0);
  update public.jobs set status='queued',locked_by=null,locked_until=null where id=job;
  update public.jobs set status='running',locked_by=worker,locked_until=now()+interval '1 minute' where id=job;
  assert (select image_request_id=attempt from public.jobs where id=job);
  select * into entry from public.reserve_image_ai_call(site,job,worker,null,model,'illustrate','fallback',0,4000);
  perform public.settle_ai_call(entry.id,'uncertain',0,0,null,'network timeout',0);
  assert (select spend_usd=.05 from public.website_image_spend where website_id=site);
  begin
    perform public.reserve_image_ai_call(site,job,worker,null,model,'screen','retry',0,1);
    raise exception 'Uncertain call lost across worker leases';
  exception when sqlstate 'PN004' then null; end;
  -- A different editor search shares the monthly cap but starts a fresh per-image allowance.
  update public.websites set monthly_image_budget_usd=.07 where id=site;
  select * into entry from public.reserve_image_ai_call(site,null,null,editor,model,'screen','editor',0,2000);
  assert entry.image_request_id=editor;
  prior:=entry.id;
  begin
    perform public.reserve_image_ai_call(site,null,null,gen_random_uuid(),model,'screen','other editor',0,1);
    raise exception 'Monthly cap ignored';
  exception when sqlstate 'PN005' then null; end;
  -- Other website and unrelated operations still work.
  perform public.reserve_image_ai_call(other_site,null,null,editor,model,'screen','other site',0,1000);
  perform public.reserve_editor_ai_call(site,model,'seo','seo',0,1000);
  perform public.reserve_ai_call(job,worker,model,'verify','verify',0,1000,0);
  assert (select spend_usd=.07 from public.website_image_spend where website_id=site);
  perform public.settle_ai_call(prior,'failed',0,0,null,'not billed',0);
  assert (select spend_usd=.05 from public.website_image_spend where website_id=site);
  update public.ai_usage set created_at=now()-interval '2 months' where website_id=site;
  assert (select spend_usd=.04 from public.website_image_spend where website_id=site);
  update public.websites set monthly_image_budget_usd=null,image_budget_usd=.25 where id=site;
  select * into entry from public.reserve_image_ai_call(site,null,null,editor,model,'search','search',0,1000);
  assert entry.reserved_cost_usd=.08;
  begin
    perform public.reserve_image_ai_call(site,null,null,editor,model,'search','second',0,1000);
    raise exception 'Extra round accepted';
  exception when sqlstate 'PN006' then null; end;
  update public.websites set image_search_rounds=2 where id=site;
  perform public.reserve_image_ai_call(site,null,null,editor,model,'search','second',0,1000);
  -- For the prompt-priced model one search fits alongside the brief and a final screen.
  update public.websites set image_budget_usd=.05, image_search_rounds=1 where id=site;
  editor:=gen_random_uuid();
  select * into entry from public.reserve_image_ai_call(site,null,null,editor,model,'screen','plan',0,100);
  select * into entry from public.reserve_image_ai_call(site,null,null,editor,'gemini-2.5-flash-lite','search','fixed',1000,2048);
  assert entry.reserved_cost_usd=.03591920;
  perform public.settle_ai_call(entry.id,'completed',1000,500,null,null,1);
  assert (select estimated_cost_usd=.0353 from public.ai_usage where id=entry.id);
  perform public.reserve_image_ai_call(site,null,null,editor,model,'screen','final',0,1000);
  begin
    perform public.reserve_image_ai_call(site,null,null,editor,model,'screen','over',0,400);
    raise exception 'Image cap ignored after search';
  exception when sqlstate 'PN004' then null; end;
  begin
    perform public.reserve_image_ai_call(site,null,null,gen_random_uuid(),model,'search','query price',0,1);
    raise exception 'Per-query model reserved as one prompt';
  exception when sqlstate 'PN004' then null; end;
  update public.websites set image_budget_usd=0 where id=site;
  begin
    perform public.reserve_image_ai_call(site,null,null,gen_random_uuid(),model,'screen','disabled',0,1);
    raise exception 'Zero budget accepted';
  exception when sqlstate 'PN004' then null; end;
  update public.jobs set status='succeeded',locked_by=null,locked_until=null where id=job;
  update public.jobs set status='queued',step='reillustrate' where id=job;
  assert (select image_request_id<>attempt from public.jobs where id=job);
  update public.websites set image_budget_usd=.05 where id=site;
  update public.jobs set status='running',step='illustrate',locked_by=worker,locked_until=now()+interval '2 minutes' where id=job;
  select * into entry from public.reserve_image_ai_call(site,job,worker,null,'gemini-2.5-flash-lite','search','fixed worker',1000,2048);
  assert entry.reserved_cost_usd=.03591920;
end $$;
rollback;
