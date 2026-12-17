-- Disposable database through migration 78. Only the current file is indexed.
begin;
insert into public.websites (id,name,slug,domain,language)
values ('10000000-0000-4000-8000-000000000078','Image checks','checks','checks.test','en');
insert into public.articles (id,website_id,title,status)
values ('20000000-0000-4000-8000-000000000078','10000000-0000-4000-8000-000000000078','Legacy approval','approved');
insert into public.article_images (id,website_id,article_id,storage_path,source_kind)
values ('30000000-0000-4000-8000-000000000078','10000000-0000-4000-8000-000000000078',
  '20000000-0000-4000-8000-000000000078','original.jpg','owned');
set local role service_role;
do $$
declare img uuid := '30000000-0000-4000-8000-000000000078';
begin
  assert not has_table_privilege('authenticated','public.featured_image_checks','select');
  assert not has_table_privilege('authenticated','public.featured_image_index','select');
  assert not has_table_privilege('anon','public.featured_image_index','select');
  assert (select approved and needs_check from public.featured_image_index where id = img);
  insert into public.featured_image_checks (image_id,website_id,storage_path,hashes,size_ok)
    select id,website_id,storage_path,'["old"]',false from public.article_images where id = img;
  assert (select approved and not needs_check and not size_ok and hashes->>0 = 'old'
          from public.featured_image_index where id = img);
  update public.article_images set storage_path='replacement.jpg' where id=img;
  assert (select needs_check and hashes is null and size_ok is null from public.featured_image_index where id = img);
  update public.featured_image_checks set storage_path='replacement.jpg',hashes=null,size_ok=null,retry_after=now()+interval '1 hour'
    where image_id=img;
  assert (select not needs_check and hashes is null from public.featured_image_index where id = img);
  update public.featured_image_checks set retry_after=now()-interval '1 minute' where image_id=img;
  assert (select needs_check from public.featured_image_index where id = img);
  insert into public.story_candidates(id,website_id,url,title,fingerprint,status)
    values ('40000000-0000-4000-8000-000000000078','10000000-0000-4000-8000-000000000078','https://checks.test/article','Story','story','selected');
  insert into public.jobs(website_id,article_id,story_id,state)
    select website_id,article_id,'40000000-0000-4000-8000-000000000078',
      '{"featured_visual":{"path":"replacement.jpg","hashes":["new"]}}' from public.article_images where id=img;
  assert (select not needs_check and size_ok and hashes->>0 = 'new' from public.featured_image_index where id = img);
  update public.article_images set storage_path='changed.jpg' where id=img;
  assert (select needs_check and hashes is null from public.featured_image_index where id = img);
  update public.article_images set role='option' where id=img;
  assert not exists (select from public.featured_image_index where id=img);
  delete from public.article_images where id=img;
  assert not exists (select from public.featured_image_checks where image_id=img);
end $$;
rollback;
