-- Disposable local database only, with migrations through 77 applied. Fixtures roll back.
begin;

create function pg_temp.expect_duplicate(statement text) returns void language plpgsql as $$
begin
  execute statement;
  raise exception 'Expected featured image reuse to be blocked';
exception when sqlstate 'PN001' then null;
end;
$$;

insert into public.websites (id, name, slug, domain, language) values
  ('10000000-0000-4000-8000-000000000731', 'First', 'image-first', 'first.test', 'en'),
  ('10000000-0000-4000-8000-000000000732', 'Second', 'image-second', 'second.test', 'ar');
insert into public.articles (id, website_id, title) values
  ('20000000-0000-4000-8000-000000000731', '10000000-0000-4000-8000-000000000731', 'First article'),
  ('20000000-0000-4000-8000-000000000732', '10000000-0000-4000-8000-000000000732', 'Second article'),
  ('20000000-0000-4000-8000-000000000733', '10000000-0000-4000-8000-000000000731', 'Another article on the first site');

-- Two Storage objects on different sites contain the same file; a third is unique.
insert into storage.objects (bucket_id, name, metadata) values
  ('article-images', 'first/a.jpg', '{"eTag":"\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\""}'),
  ('article-images', 'second/b.jpg', '{"etag":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}'),
  ('article-images', 'second/c.jpg', '{"eTag":"\"cccccccccccccccccccccccccccccccc\""}');
insert into public.article_images (id, article_id, website_id, role, storage_path, source_kind) values
  ('30000000-0000-4000-8000-000000000731', '20000000-0000-4000-8000-000000000731',
   '10000000-0000-4000-8000-000000000731', 'featured', 'first/a.jpg', 'owned'),
  ('30000000-0000-4000-8000-000000000732', '20000000-0000-4000-8000-000000000732',
   '10000000-0000-4000-8000-000000000732', 'featured', 'second/c.jpg', 'owned'),
  ('30000000-0000-4000-8000-000000000733', '20000000-0000-4000-8000-000000000732',
   '10000000-0000-4000-8000-000000000732', 'option', 'second/b.jpg', 'owned'),
  ('30000000-0000-4000-8000-000000000734', '20000000-0000-4000-8000-000000000733',
   '10000000-0000-4000-8000-000000000731', 'option', 'first/a.jpg', 'owned');

-- A second article on the same site also needs a distinct original.
select pg_temp.expect_duplicate($$update public.article_images set role='featured'
  where id='30000000-0000-4000-8000-000000000734'$$);

-- Simulate a pre-migration duplicate and ensure it is stopped at approval.
alter table public.article_images disable trigger article_images_no_cross_site_featured_reuse;
update public.article_images set role='featured',image_identity='file:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  where id='30000000-0000-4000-8000-000000000734';
alter table public.article_images enable trigger article_images_no_cross_site_featured_reuse;
select pg_temp.expect_duplicate($$update public.articles set status='approved'
  where id='20000000-0000-4000-8000-000000000733'$$);
update public.article_images set role='option' where id='30000000-0000-4000-8000-000000000734';

select pg_temp.expect_duplicate($$update public.article_images set storage_path = 'second/b.jpg', image_identity = 'fake'
  where id = '30000000-0000-4000-8000-000000000732'$$);
select pg_temp.expect_duplicate($$select public.choose_article_featured_image(
  '20000000-0000-4000-8000-000000000732', '30000000-0000-4000-8000-000000000733')$$);

do $$
begin
  if not exists (select 1 from public.article_images where id = '30000000-0000-4000-8000-000000000732' and role = 'featured') then
    raise exception 'Failed promotion removed the previously featured image';
  end if;
  if not public.featured_image_used_elsewhere('10000000-0000-4000-8000-000000000732', 'file:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    or public.featured_image_used_elsewhere('10000000-0000-4000-8000-000000000731', 'file:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') then
    raise exception 'Draft preflight did not distinguish another site from the same site';
  end if;
end;
$$;

-- The same file can still be used inline on the second site.
update public.article_images set role = 'inline' where id = '30000000-0000-4000-8000-000000000733';

-- Older remote image references are compared by their stored URL.
update public.article_images set storage_path = null, url = 'https://images.test/photo.jpg'
  where id = '30000000-0000-4000-8000-000000000731';
select pg_temp.expect_duplicate($$update public.article_images set storage_path = null, url = 'https://images.test/photo.jpg'
  where id = '30000000-0000-4000-8000-000000000732'$$);

set local role authenticated;
do $$
begin
  perform public.featured_image_used_elsewhere('10000000-0000-4000-8000-000000000732', 'file:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  raise exception 'Expected the cross-site lookup to be callable only by the service role';
exception when insufficient_privilege then null;
end;
$$;
rollback;
