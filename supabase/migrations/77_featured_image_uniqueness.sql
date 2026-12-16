-- Extend migration 73's lock to same-site reuse too. Existing published posts are left intact.
create or replace function public.prevent_featured_image_reuse()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.image_identity := case when new.role = 'featured'
    then public.article_image_identity(new.storage_path, new.url) end;
  if new.image_identity is null then return new; end if;
  if tg_op = 'UPDATE' and old.role = 'featured' and old.website_id = new.website_id
    and old.article_id = new.article_id and old.image_identity is not distinct from new.image_identity then
    return new;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('featured-image:' || new.image_identity, 0));
  if exists (
    select 1 from public.article_images i
    where i.role = 'featured' and i.image_identity = new.image_identity and i.id <> new.id
  ) then
    raise exception using errcode = 'PN001', message = 'This featured image is already used on another article. Choose a different image.';
  end if;
  return new;
end;
$$;

-- Catch duplicates predating the upload guard before either an editor or automation approves.
create function public.check_approval_image()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select 1 from public.article_images own join public.article_images other
      on other.image_identity = own.image_identity and other.role = 'featured' and other.article_id <> own.article_id
    where own.article_id = new.id and own.website_id = new.website_id and own.role = 'featured'
  ) then
    raise exception using errcode = 'PN001', message = 'Replace the reused featured image before approving this article.';
  end if;
  return new;
end;
$$;
revoke all on function public.check_approval_image() from public, anon, authenticated;
create trigger articles_check_approval_image before update of status on public.articles
  for each row when (new.status = 'approved' and old.status is distinct from new.status)
  execute function public.check_approval_image();
