-- Disposable database through migration 80. Force deferred checks before rolling back.
begin;
insert into auth.users (id,email) values ('00000000-0000-4000-8000-000000000080','review@test.invalid');
insert into public.websites (id,name,slug,domain,automation_mode,automation_paused)
  values ('10000000-0000-4000-8000-000000000080','Review','review-80','review.test','review',false);
insert into public.website_members (website_id,user_id) values
  ('10000000-0000-4000-8000-000000000080','00000000-0000-4000-8000-000000000080');
update public.network_settings set automation_paused=false;

set local role service_role;
do $$
declare
  site uuid := '10000000-0000-4000-8000-000000000080';
  worker uuid := gen_random_uuid();
  story uuid; job uuid; article uuid; images jsonb;
begin
  assert not has_function_privilege('authenticated','public.complete_draft_job(uuid,uuid)','execute');
  for n in 1..3 loop
    images := case n
      when 1 then '[]'::jsonb
      when 2 then '[{"role":"option","source_kind":"owned","storage_path":"option.jpg"}]'::jsonb
      else '[{"role":"featured","source_kind":"owned","storage_path":"featured.jpg"}]'::jsonb end;
    insert into public.story_candidates(website_id,url,title,fingerprint,status)
      values(site,'https://review.test/'||n,'News '||n,'review-'||n,'selected') returning id into story;
    insert into public.jobs(website_id,story_id,status,step,locked_by,locked_until,attempt_count,state)
      values(site,story,'running','create_article',worker,now()+interval '2 minutes',1,
        jsonb_build_object('draft',jsonb_build_object('title','News '||n,'body','Verified text'),
          'images',images,'verification','{}'::jsonb,'warnings','["keep"]'::jsonb))
      returning id into job;
    article := public.complete_draft_job(job,worker);
    assert (select body='Verified text' and review_note like '%keep%' and
      case when n=3 then status='in_review' and submitted_at is not null
        else status='draft' and submitted_at is null end from public.articles where id=article);
    assert (select status='succeeded' and article_id=article from public.jobs where id=job);
  end loop;
end $$;
set constraints articles_require_review_featured_image immediate;

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000080',true);
do $$
declare
  site uuid := '10000000-0000-4000-8000-000000000080';
  article uuid := gen_random_uuid();
begin
  insert into public.articles(id,website_id,title,private,created_by)
    values(article,site,'Private draft',true,auth.uid());
  insert into public.article_images(website_id,article_id,role,storage_path,source_kind)
    values(site,article,'inline','inline.jpg','owned');
  begin
    update public.articles set status='in_review' where id=article;
    raise exception 'An inline image must not allow submission';
  exception when sqlstate 'PN002' then null;
  end;
  assert (select status='draft' and private from public.articles where id=article);
  insert into public.article_images(website_id,article_id,role,storage_path,source_kind)
    values(site,article,'featured','editor.jpg','owned');
  update public.articles set status='in_review' where id=article;
  assert (select status='in_review' and not private from public.articles where id=article);
end $$;
rollback;
