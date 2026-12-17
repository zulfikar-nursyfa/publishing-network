-- A file can be screened before either the article or its image row exists.
-- Stage only server-computed fingerprints. The attachment transaction consumes
-- them and makes them visible immediately, including for manual uploads.
create table public.featured_image_candidates (
  storage_path text primary key,
  website_id uuid not null references public.websites(id) on delete cascade,
  article_id uuid not null,
  hashes jsonb not null check (jsonb_typeof(hashes) = 'array'),
  staged_at timestamptz not null default now()
);
alter table public.featured_image_candidates enable row level security;
revoke all on public.featured_image_candidates from public, anon, authenticated;
grant select, insert, update on public.featured_image_candidates to service_role;

create function public.attach_featured_image_check()
returns trigger language plpgsql security definer set search_path = '' as $$
declare fingerprints jsonb;
begin
  delete from public.featured_image_candidates
    where storage_path = new.storage_path and website_id = new.website_id and article_id = new.article_id
    returning hashes into fingerprints;
  -- Legacy writes and moves without a staged check are handled by the existing scan.
  if fingerprints is null then return new; end if;

  -- A crop can have a different ETag. Serialize the final comparison and index
  -- write, using the same 144-bit Hamming distance as visual-match.js.
  if jsonb_array_length(fingerprints) > 0 then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('featured-visual', 0));
    if exists (
      select 1 from public.featured_image_index i
      cross join lateral jsonb_array_elements_text(i.hashes) as previous(h)
      cross join jsonb_array_elements_text(fingerprints) as candidate(h)
      where i.article_id <> new.article_id and i.hashes is not null
        and case when previous.h ~ '^[0-9a-f]{36}$' and candidate.h ~ '^[0-9a-f]{36}$'
          then bit_count(('x' || previous.h)::bit(144) # ('x' || candidate.h)::bit(144)) <= 16
          else false end
    ) then
      raise exception using errcode = 'PN001', message = 'This photograph is already featured on another article. Choose a different image.';
    end if;
  end if;
  insert into public.featured_image_checks(image_id, website_id, storage_path, hashes, size_ok)
    values (new.id, new.website_id, new.storage_path, fingerprints, true)
    on conflict (image_id) do update set website_id = excluded.website_id, storage_path = excluded.storage_path,
      hashes = excluded.hashes, size_ok = true, retry_after = null;
  -- Discard abandoned preflights, including uploads that lost a race.
  delete from public.featured_image_candidates where staged_at < now() - interval '1 day';
  return new;
end;
$$;
revoke all on function public.attach_featured_image_check() from public, anon, authenticated;
create trigger article_images_attach_check after insert or update of role, storage_path, website_id, article_id
  on public.article_images for each row when (new.role = 'featured' and new.storage_path is not null)
  execute function public.attach_featured_image_check();

-- Reject exactly the image the editor saw. Removing it and scheduling its
-- replacement must either both succeed or both roll back.
create function public.reject_article_featured_image(target_website uuid, target_article uuid,
  target_image uuid, expected_update timestamptz, visual_hashes jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare removed public.article_images; queued uuid;
begin
  perform 1 from public.articles where id = target_article and website_id = target_website
    and origin = 'automated' and status in ('draft','in_review','rejected') and not private
    and wp_post_id is null and published_at is null for update;
  if not found then raise exception 'This article is no longer eligible for image replacement.'; end if;
  delete from public.article_images where id = target_image and website_id = target_website
    and article_id = target_article and role = 'featured' and updated_at = expected_update
    and wp_media_id is null returning * into removed;
  if not found then raise exception 'The featured image changed. Reload and try again.'; end if;
  update public.jobs set step = 'reillustrate', status = 'queued', run_after = now(), attempt_count = 0,
    last_error = null, waiting_kind = null, waiting_reason = null, waiting_since = null,
    state = (state - array['image_fallback','pending_illustration','illustration_retry','replace_featured','featured_visual','images'])
      || jsonb_build_object('rejected_images', coalesce(state->'rejected_images','[]'::jsonb)
        || jsonb_build_array(jsonb_build_object('identity', removed.image_identity, 'hashes', visual_hashes)))
    where article_id = target_article and website_id = target_website and status = 'succeeded'
    returning id into queued;
  if queued is null then raise exception 'A check is already running or this article has no draft job.'; end if;
  return queued;
end;
$$;
revoke all on function public.reject_article_featured_image(uuid, uuid, uuid, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.reject_article_featured_image(uuid, uuid, uuid, timestamptz, jsonb) to service_role;
