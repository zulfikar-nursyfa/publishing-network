-- Disposable local database through migration 79. Two language jobs screen
-- different files before either commits. Only one can attach the photograph.
begin;
set local role service_role;
do $$
declare
  en uuid := gen_random_uuid(); ar uuid := gen_random_uuid();
  first_id uuid := gen_random_uuid(); second_id uuid := gen_random_uuid();
  story uuid := gen_random_uuid(); job uuid := gen_random_uuid(); image public.article_images;
  original jsonb := jsonb_build_array(repeat('a',36));
  crop jsonb := jsonb_build_array('5555' || repeat('a',32));
  alternative jsonb := jsonb_build_array(repeat('5',36));
begin
  assert not has_table_privilege('authenticated','public.featured_image_candidates','select');
  assert not has_function_privilege('authenticated',
    'public.reject_article_featured_image(uuid,uuid,uuid,timestamptz,jsonb)','execute');
  insert into public.websites(id,name,slug,domain,language) values
    (en,'First','selection-en','en.test','en'), (ar,'Second','selection-ar','ar.test','ar');
  insert into public.articles(id,website_id,origin,title,story_fingerprint,status) values
    (first_id,en,'automated','News','event','in_review'), (second_id,ar,'automated','خبر','event','in_review');
  insert into public.featured_image_candidates(storage_path,website_id,article_id,hashes) values
    ('a.jpg',en,first_id,original), ('b.jpg',ar,second_id,crop), ('c.jpg',ar,second_id,alternative);
  insert into public.article_images(article_id,website_id,storage_path,source_kind) values
    (first_id,en,'a.jpg','owned');
  assert (select hashes = original and size_ok from public.featured_image_index where article_id = first_id);
  begin
    insert into public.article_images(article_id,website_id,storage_path,source_kind)
      values (second_id,ar,'b.jpg','owned');
    raise exception 'Expected the second attachment to lose the race';
  exception when sqlstate 'PN001' then null;
  end;
  insert into public.article_images(article_id,website_id,storage_path,source_kind)
    values (second_id,ar,'c.jpg','owned') returning * into image;
  assert (select hashes = alternative from public.featured_image_index where article_id = second_id);
  begin
    update public.article_images set storage_path='b.jpg' where id=image.id;
    raise exception 'Expected replacement to keep the previous image';
  exception when sqlstate 'PN001' then null;
  end;

  insert into public.story_candidates(id,website_id,url,title,fingerprint,status)
    values(story,ar,'https://ar.test/news','خبر','event','used');
  insert into public.jobs(id,website_id,story_id,article_id,status,state) values
    (job,ar,story,second_id,'queued','{"pending_illustration":{},"warnings":["keep"],"illustration_retry":true}');
  begin
    perform public.reject_article_featured_image(ar,second_id,image.id,image.updated_at,alternative);
    raise exception 'Expected busy job to stop removal';
  exception when raise_exception then
    assert sqlerrm like 'A check is already%';
  end;
  assert exists(select from public.article_images where id=image.id and storage_path='c.jpg');
  update public.jobs set status='succeeded' where id=job;
  begin
    perform public.reject_article_featured_image(ar,second_id,image.id,image.updated_at - interval '1 minute',alternative);
    raise exception 'Expected stale action to fail';
  exception when raise_exception then
    assert sqlerrm like 'The featured image changed%';
  end;
  assert public.reject_article_featured_image(ar,second_id,image.id,image.updated_at,alternative) = job;
  assert not exists(select from public.article_images where id=image.id);
  assert (select status='queued' and step='reillustrate' and state->'warnings'->>0='keep'
    and not (state ?| array['pending_illustration','illustration_retry'])
    and state->'rejected_images'->0->'hashes'=alternative
    and state->'rejected_images'->0->>'identity'=image.image_identity from public.jobs where id=job);
  -- Reject a second replacement. Both fingerprints must survive the next lease.
  update public.jobs set status='succeeded', step='create_article' where id=job;
  insert into public.article_images(article_id,website_id,storage_path,source_kind)
    values (second_id,ar,'d.jpg','owned') returning * into image;
  assert public.reject_article_featured_image(ar,second_id,image.id,image.updated_at,'[]'::jsonb) = job;
  assert (select status='queued' and step='reillustrate'
    and jsonb_array_length(state->'rejected_images')=2
    and state->'rejected_images'->0->'hashes'=alternative
    and state->'rejected_images'->1->>'identity'=image.image_identity from public.jobs where id=job);
  assert exists(select from public.article_images where article_id=first_id and storage_path='a.jpg');
end $$;
rollback;
