-- Disposable database through migration 75. No live articles or files required.
begin;
insert into auth.users (id,email) values ('00000000-0000-4000-8000-000000000751','editor75@test.invalid');
update public.profiles set role='admin' where id='00000000-0000-4000-8000-000000000751';
insert into public.websites (id,name,slug,domain,language) values
  ('10000000-0000-4000-8000-000000000751','Position','position','position.test','ar');
insert into public.articles (id,website_id,title,status) values
  ('20000000-0000-4000-8000-000000000751','10000000-0000-4000-8000-000000000751','Story','in_review');
insert into public.article_images (id,article_id,website_id,role,storage_path,source_kind) values
  ('30000000-0000-4000-8000-000000000751','20000000-0000-4000-8000-000000000751',
   '10000000-0000-4000-8000-000000000751','featured','one.jpg','owned'),
  ('30000000-0000-4000-8000-000000000752','20000000-0000-4000-8000-000000000751',
   '10000000-0000-4000-8000-000000000751','option','two.jpg','owned');

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000000751';
do $$
declare
  article uuid := '20000000-0000-4000-8000-000000000751';
  image uuid := '30000000-0000-4000-8000-000000000751';
begin
  update public.article_images set focal_x=0, focal_y=100 where id=image;
  if not found then raise exception 'Editable image unavailable'; end if;
  perform public.choose_article_featured_image(article,'30000000-0000-4000-8000-000000000752');
  if not exists (select 1 from public.article_images where id=image and role='option' and focal_x=0 and focal_y=100)
    or not exists (select 1 from public.article_images where article_id=article and role='featured' and focal_x is null and focal_y is null)
    then raise exception 'Position did not follow the image'; end if;
  perform public.choose_article_featured_image(article,image);
  begin
    update public.article_images set focal_x=null where id=image;
    raise exception 'Accepted partial pair';
  exception when check_violation then null; end;
  begin
    update public.article_images set focal_y=101 where id=image;
    raise exception 'Accepted invalid percentage';
  exception when check_violation then null; end;
  begin
    update public.article_images set role='inline' where id=image;
    raise exception 'Accepted inline position';
  exception when check_violation then null; end;
  update public.article_images set focal_x=null,focal_y=null where id=image;
end;
$$;
reset role;
update public.articles set status='approved' where id='20000000-0000-4000-8000-000000000751';
do $$
begin
  update public.article_images set focal_x=50,focal_y=50 where id='30000000-0000-4000-8000-000000000751';
  raise exception 'Accepted change after approval';
exception when insufficient_privilege then null;
end;
$$;
rollback;
