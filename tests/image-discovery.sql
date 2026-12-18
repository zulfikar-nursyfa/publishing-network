-- Roll back every fixture. No real article or external Storage required.
begin;
insert into auth.users(id,email) values('00000000-0000-4000-8000-000000000081','editor81@example.test');
insert into public.websites(id,name,slug,domain) values('10000000-0000-4000-8000-000000000081','Images','images81','images81.test');
insert into public.website_members(website_id,user_id) values
  ('10000000-0000-4000-8000-000000000081','00000000-0000-4000-8000-000000000081');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000081',true);
do $$
declare site uuid:='10000000-0000-4000-8000-000000000081'; a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid();
  warning text:='INTERNAL TEST ONLY. Replace before launch. Publication rights not cleared.';
  prior public.article_images; chosen uuid; fields jsonb;
begin
  assert not has_table_privilege('authenticated','public.image_acquisitions','select');
  assert not has_table_privilege('authenticated','public.image_provenance','update');
  insert into public.articles(id,website_id,title) values (a,site,'Original'),(b,site,'Alternative');
  insert into public.article_images(website_id,article_id,storage_path,source_kind,license)
    values(site,a,'original.jpg','owned',warning) returning * into prior;
  update public.article_images set credit='New credit',license=null,internal_test=false where id=prior.id;
  assert (select internal_test from public.article_images where id=prior.id);
  update public.articles set status='in_review' where id=a;
  -- Marker is informational. Existing approval and copy paths stay available.
  insert into public.articles(website_id,title,status,copied_from) values(site,'Copy','approved',a);
  fields:='{"provider_asset":"web:one","source_kind":"press","source_url":"https://example.test/gallery","alt_text":"Care visit","credit":"Publisher","caption":"Clinic","focal_x":17,"focal_y":29,"internal_test":true}';
  insert into public.image_provenance(storage_path,website_id,article_id,identity,original_identity,fields)
    values ('first.jpg',site,a,'file:1','file:2',fields),('second.jpg',site,b,'file:3','file:4',fields);
  insert into public.featured_image_candidates(storage_path,website_id,article_id,hashes) values ('first.jpg',site,a,'[]');
  select * into prior from public.article_images where article_id=a;
  begin
    perform public.select_image_alternative(site,a,1,'in_review',prior.id,prior.updated_at,'first.jpg');
    raise exception 'Stale article accepted';
  exception when raise_exception then assert sqlerrm like 'Article changed%'; end;
  begin
    perform public.select_image_alternative(site,a,2,'in_review',prior.id,prior.updated_at-interval '1 minute','first.jpg');
    raise exception 'Stale image accepted';
  exception when raise_exception then assert sqlerrm like 'The featured image changed%'; end;
  assert (select role='featured' from public.article_images where id=prior.id);
  chosen:=public.select_image_alternative(site,a,2,'in_review',prior.id,prior.updated_at,'first.jpg');
  assert (select role='option' and internal_test from public.article_images where id=prior.id);
  assert (select role='featured' and internal_test and provider_asset='web:one' and focal_x=17 and focal_y=29
    and caption='Clinic' and credit='Publisher' and license is null from public.article_images where id=chosen);
  assert (select count(*)=2 from public.outstanding_test_images where article_id=a);
  begin
    insert into public.article_images(website_id,article_id,storage_path,source_kind) values(site,b,'second.jpg','owned');
    raise exception 'Expected provider duplicate';
  exception when sqlstate 'PN001' then null; end;
  update public.article_images set storage_path='fresh.jpg',source_kind='owned' where id=chosen;
  assert (select not internal_test and provider_asset is null from public.article_images where id=chosen);
  update public.articles set status='approved' where id=a;
  insert into public.image_acquisitions(website_id,article_id,provider,asset_id,candidate)
    values(site,a,'shutterstock','1','{}');
  begin
    insert into public.image_acquisitions(website_id,article_id,provider,asset_id,candidate) values(site,b,'shutterstock','1','{}');
    raise exception 'Duplicate charge allowed';
  exception when unique_violation then null; end;
  begin
    insert into public.image_acquisitions(website_id,article_id,provider,asset_id,candidate) values(site,a,'shutterstock','2','{}');
    raise exception 'Second purchase allowed';
  exception when unique_violation then null; end;
end $$;

-- Exercise the worker's actual transaction, including the old insert column list.
update public.websites set automation_mode='review',automation_paused=false where slug='images81';
update public.network_settings set automation_paused=false;
set local role service_role;
do $$
declare site uuid:='10000000-0000-4000-8000-000000000081';
  worker uuid:=gen_random_uuid(); article uuid:=gen_random_uuid(); story uuid; job uuid;
  fields jsonb:='{"role":"featured","storage_path":"worker.jpg","source_kind":"press","internal_test":true,
    "provider_asset":"web:worker","caption":"Monitoring","source_url":"https://example.test/photo",
    "credit":"Clinic","alt_text":"A nurse at work","focal_x":25,"focal_y":38}';
begin
  insert into public.image_provenance(storage_path,website_id,article_id,identity,original_identity,fields)
    values('worker.jpg',site,article,'file:5','file:6',fields);
  insert into public.featured_image_candidates(storage_path,website_id,article_id,hashes) values ('worker.jpg',site,article,'[]');
  insert into public.story_candidates(website_id,url,title,fingerprint,status)
    values(site,'https://images81.test/article','Care','discovery-81','selected') returning id into story;
  insert into public.jobs(website_id,story_id,status,step,locked_by,locked_until,attempt_count,state)
    values(site,story,'running','create_article',worker,now()+interval '2 minutes',1,
      jsonb_build_object('article_id',article,'draft',jsonb_build_object('title','Care','body','Verified text'),
        'images',jsonb_build_array(fields),'verification','{}'::jsonb))
    returning id into job;
  assert public.complete_draft_job(job,worker)=article;
  assert (select status='in_review' and body='Verified text' from public.articles where id=article);
  update public.articles set status='approved' where id=article;
  assert (select status='approved' from public.articles where id=article);
  assert (select internal_test and provider_asset='web:worker' and caption='Monitoring' and credit='Clinic'
    and alt_text='A nurse at work' and focal_x=25 and focal_y=38 and license is null
    from public.article_images where article_id=article and role='featured');
end $$;
set constraints articles_require_review_featured_image immediate;
rollback;
