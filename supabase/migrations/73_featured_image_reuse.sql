-- Compare stored bytes across sites, independent of each article's storage path.
-- Article uploads are single-part objects. Their Storage ETag is the MD5 of the file.
alter table public.article_images add column image_identity text;

create function public.article_image_identity(path text, remote_url text)
returns text language sql stable set search_path = '' as $$
  select coalesce(
    (select 'file:' || lower(trim(both '"' from coalesce(o.metadata->>'eTag', o.metadata->>'etag')))
     from storage.objects o
     where o.bucket_id = 'article-images' and o.name = path
       and trim(both '"' from coalesce(o.metadata->>'eTag', o.metadata->>'etag')) ~* '^[0-9a-f]{32}$'),
    'url:' || remote_url,
    'path:' || path
  );
$$;
revoke all on function public.article_image_identity(text, text) from public, anon, authenticated;

-- Backfill the existing image rows without changing published content or old duplicates.
update public.article_images
  set image_identity = public.article_image_identity(storage_path, url)
  where role = 'featured';

create index article_images_featured_identity_idx on public.article_images (image_identity, website_id)
  where role = 'featured';

-- Used by the draft worker before upload. The trigger below rechecks when the image is attached.
create function public.featured_image_used_elsewhere(target_website uuid, identity text)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.article_images
    where role = 'featured' and image_identity = identity and website_id <> target_website
  );
$$;
revoke all on function public.featured_image_used_elsewhere(uuid, text) from public, anon, authenticated;
grant execute on function public.featured_image_used_elsewhere(uuid, text) to service_role;

create function public.prevent_featured_image_reuse()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.image_identity := case when new.role = 'featured'
    then public.article_image_identity(new.storage_path, new.url) end;
  if new.image_identity is null then return new; end if;
  if tg_op = 'UPDATE' and old.role = 'featured' and old.website_id = new.website_id
    and old.image_identity is not distinct from new.image_identity then
    return new;
  end if;

  -- Serialize attaches and moves of the same image. The check after the lock sees the winner.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('featured-image:' || new.image_identity, 0));
  if exists (
    select 1 from public.article_images i
    where i.role = 'featured' and i.image_identity = new.image_identity
      and i.website_id <> new.website_id and i.id <> new.id
  ) then
    raise exception using errcode = 'PN001', message = 'This featured image is already used on another website. Choose a different image.';
  end if;
  return new;
end;
$$;
revoke all on function public.prevent_featured_image_reuse() from public, anon, authenticated;

create trigger article_images_no_cross_site_featured_reuse
  before insert or update of role, website_id, storage_path, url, image_identity on public.article_images
  for each row execute function public.prevent_featured_image_reuse();

-- Demotion and promotion are one transaction, so a duplicate cannot remove the current image.
create function public.choose_article_featured_image(target_article uuid, option_image uuid)
returns void language plpgsql set search_path = '' as $$
begin
  perform 1 from public.articles where id = target_article
    and status in ('draft', 'in_review', 'rejected') for update;
  if not found then raise exception 'The article is unavailable or no longer editable. Reload and try again.'; end if;
  update public.article_images set role = 'option', wp_media_id = null
    where article_id = target_article and role = 'featured';
  update public.article_images set role = 'featured', wp_media_id = null
    where article_id = target_article and id = option_image and role = 'option';
  if not found then raise exception 'That image is unavailable. Reload and try again.'; end if;
end;
$$;
revoke all on function public.choose_article_featured_image(uuid, uuid) from public, anon;
grant execute on function public.choose_article_featured_image(uuid, uuid) to authenticated;

-- Syndicated copies retain their inline images. The original owns its featured image.
create or replace function public.copy_article(source_article uuid, target_website uuid, new_article uuid,
  fallback_category uuid, publish_at timestamptz, actor uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare a public.articles; w public.websites; old_site public.websites; new_category uuid;
  img public.article_images; new_image uuid; new_body text;
begin
  if not public.is_system_request() then raise exception 'Service only'; end if;
  select * into a from public.articles where id = source_article for share;
  if a.id is null then raise exception 'Article not found'; end if;
  if a.status <> 'published' or a.wp_post_id is null then raise exception 'Only published articles are copied.'; end if;
  if a.website_id = target_website then raise exception 'The article is already on that website.'; end if;
  select * into w from public.websites where id = target_website;
  if w.id is null or w.archived_at is not null then raise exception 'That website is archived or does not exist.'; end if;
  select * into old_site from public.websites where id = a.website_id;
  if w.language <> old_site.language then raise exception 'That website is in another language.'; end if;
  if w.niche_id is distinct from old_site.niche_id then raise exception 'That website is in another niche.'; end if;
  if exists (select 1 from public.articles where website_id = w.id and copied_from = a.id) then
    raise exception 'Already copied to that website.';
  end if;
  if a.story_fingerprint is not null and exists (select 1 from public.articles
      where website_id = w.id and story_fingerprint = a.story_fingerprint) then
    raise exception 'That website already has an article for this story.';
  end if;
  if a.story_fingerprint is not null and exists (select 1 from public.jobs j
      join public.story_candidates s on s.id = j.story_id
      where j.website_id = w.id and j.status in ('queued', 'running') and s.fingerprint = a.story_fingerprint) then
    raise exception 'That website is drafting this story right now.';
  end if;
  -- The category with the same slug on the new website, else the one the editor chose for the batch.
  select c.id into new_category from public.categories c join public.categories old on old.slug = c.slug
    where old.id = a.category_id and c.website_id = w.id and c.archived_at is null;
  if new_category is null then
    select id into new_category from public.categories
      where id = fallback_category and website_id = w.id and archived_at is null;
  end if;
  if new_category is null then raise exception 'Choose a category on that website.'; end if;

  insert into public.articles (id, website_id, origin, status, title, slug, excerpt, body, story_fingerprint,
      human_edited_at, created_by, updated_by, submitted_at, approved_by, approved_at, category_id, scheduled_for,
      sensitive, seo_title, meta_description, focus_keyword, tags, copied_from, original_published_at)
    values (new_article, w.id, a.origin, 'approved', a.title, a.slug, a.excerpt, a.body, a.story_fingerprint,
      a.human_edited_at, actor, actor, now(), actor, now(), new_category, publish_at,
      a.sensitive, a.seo_title, a.meta_description, a.focus_keyword, a.tags, a.id,
      coalesce(a.original_published_at, a.published_at));
  insert into public.article_sources (article_id, website_id, url, title, publisher, accessed_at)
    select new_article, w.id, url, title, publisher, accessed_at from public.article_sources where article_id = a.id;

  -- Inline files were copied to <website>/<new article>/<same name> first. Media ids
  -- belong to the old site, and the body's [image:<id>] lines follow the new image ids.
  new_body := a.body;
  for img in select * from public.article_images where article_id = a.id and role = 'inline' loop
    new_image := gen_random_uuid();
    insert into public.article_images (id, article_id, website_id, role, storage_path, url, alt_text, caption, credit,
        source_kind, source_url, license, license_url, ai_model, ai_prompt, created_by)
      values (new_image, new_article, w.id, img.role,
        case when img.storage_path is null then null
          else w.id::text || '/' || new_article::text || '/' || regexp_replace(img.storage_path, '^.*/', '') end,
        img.url, img.alt_text, img.caption, img.credit, img.source_kind, img.source_url, img.license, img.license_url,
        img.ai_model, img.ai_prompt, actor);
    new_body := replace(new_body, '[image:' || img.id::text || ']', '[image:' || new_image::text || ']');
  end loop;
  if new_body is distinct from a.body then
    update public.articles set body = new_body where id = new_article;
  end if;
end;
$$;
revoke all on function public.copy_article(uuid, uuid, uuid, uuid, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.copy_article(uuid, uuid, uuid, uuid, timestamptz, uuid) to service_role;
