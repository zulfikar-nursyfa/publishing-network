-- Only future entries into review are checked. No backfill or status changes for existing articles.
-- The draft RPC creates the article and its images in the same transaction, in that order.
create function public.require_review_featured_image()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.status = 'in_review' then return null; end if;
  if not exists (select from public.articles where id = new.id and website_id = new.website_id
      and status = 'in_review') then return null; end if;

  perform 1 from public.article_images
    where website_id = new.website_id and article_id = new.id and role = 'featured'
      and (nullif(btrim(storage_path), '') is not null or url is not null)
    for share;
  if not found then
    raise exception 'Add a featured image before submitting for review.' using errcode = 'PN002';
  end if;
  return null;
end;
$$;
revoke execute on function public.require_review_featured_image() from public, anon, authenticated;
create constraint trigger articles_require_review_featured_image
  after insert or update of status on public.articles deferrable initially deferred
  for each row when (new.status = 'in_review') execute function public.require_review_featured_image();

-- Preserve migration 63's lease, controls, coverage checks and atomic attachment.
create or replace function public.complete_draft_job(target_job uuid, worker uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare j public.jobs; s public.story_candidates; draft jsonb; result uuid; ref jsonb; note text; has_featured boolean;
begin
  if not public.is_system_request() then raise exception 'Service only'; end if;
  select * into j from public.jobs where id = target_job for update;
  if j.status <> 'running' or j.locked_by is distinct from worker or j.locked_until <= now() or j.step <> 'create_article' then
    raise exception 'Draft lease lost';
  end if;
  if not exists (select 1 from public.websites w, public.network_settings n
    where w.id = j.website_id and w.archived_at is null and not w.automation_paused and w.automation_mode <> 'off' and not n.automation_paused) then
    raise exception 'Automation is paused or off';
  end if;
  select * into s from public.story_candidates where id = j.story_id for update;
  if s.status <> 'selected' then raise exception 'Story is no longer selected'; end if;
  draft = j.state->'draft';
  if draft is null or j.state->'verification' is null then raise exception 'Draft has not been verified'; end if;
  if exists (select 1 from public.articles where website_id = j.website_id and origin = 'automated'
    and story_fingerprint is distinct from s.fingerprint
    and lower(regexp_replace(trim(title), '[[:space:]]+', ' ', 'g')) = lower(regexp_replace(trim(draft->>'title'), '[[:space:]]+', ' ', 'g'))) then
    raise exception 'Another automated article already has this headline';
  end if;
  select 'AI draft. Human review is required; verify facts, dates, names and sources before approval.'
    || coalesce(E'\n\nCheck these warnings:\n- ' || string_agg(w, E'\n- '), '')
    into note from jsonb_array_elements_text(coalesce(j.state->'warnings', '[]'::jsonb)) w;
  -- Do not discard the verified text when no image passed screening.
  select exists (
    select 1 from jsonb_array_elements(coalesce(j.state->'images','[]'::jsonb)) img
      where img->>'role' = 'featured' and nullif(btrim(img->>'storage_path'), '') is not null
  ) into has_featured;
  insert into public.articles (id, website_id, origin, status, title, slug, excerpt, body, story_fingerprint,
    category_id, sensitive, submitted_at, review_note)
  values (coalesce((j.state->>'article_id')::uuid, gen_random_uuid()), j.website_id, 'automated',
    case when has_featured then 'in_review' else 'draft' end::public.article_status,
    draft->>'title', draft->>'slug', draft->>'excerpt', draft->>'body', s.fingerprint,
    (select c.id from public.categories c
      where c.id = nullif(draft->>'category_id','')::uuid and c.website_id = j.website_id), coalesce((draft->>'sensitive')::boolean, true),
    case when has_featured then now() end, left(note, 4000))
  on conflict (website_id, story_fingerprint) where story_fingerprint is not null do nothing returning id into result;
  -- A finished job never gets here again (the lease check above), so a conflict is another article.
  if result is null then
    raise exception 'This story already has an article on this website';
  end if;
  for ref in select value from jsonb_array_elements(coalesce(j.state->'sources','[]'::jsonb)) loop
    insert into public.article_sources (website_id, article_id, url, title, publisher)
      values (j.website_id, result, ref->>'url', ref->>'title', ref->>'publisher') on conflict (article_id,url) do nothing;
  end loop;
  for ref in select value from jsonb_array_elements(coalesce(j.state->'images','[]'::jsonb)) loop
    insert into public.article_images (article_id, website_id, role, storage_path, alt_text, credit, source_kind,
      source_url, license, ai_model, ai_prompt)
    values (result, j.website_id, ref->>'role', ref->>'storage_path', ref->>'alt_text', ref->>'credit',
      (ref->>'source_kind')::public.image_source_kind, ref->>'source_url', ref->>'license', ref->>'ai_model', ref->>'ai_prompt');
  end loop;
  update public.story_candidates set status = 'used' where id = s.id;
  update public.jobs set status = 'succeeded', article_id = result, locked_by = null, locked_until = null, last_error = null,
    waiting_kind = null, waiting_reason = null, waiting_since = null where id = j.id;
  return result;
end;
$$;
