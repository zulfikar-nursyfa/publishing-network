-- Coordinates are percentages from the physical left and top, including on RTL sites.
-- A null pair preserves the theme default. Options retain their position when swapped.
alter table public.article_images
  add column focal_x smallint,
  add column focal_y smallint,
  add constraint article_images_focal_point check (
    (focal_x is null and focal_y is null) or
    (role in ('featured', 'option') and focal_x is not null and focal_y is not null
      and focal_x between 0 and 100 and focal_y between 0 and 100)
  );

-- Keep the existing article/website RLS in force. Serialize focus changes with approvals.
create function public.check_image_position_editable() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' and new.focal_x is null and new.focal_y is null then
    return new;
  end if;
  perform 1 from public.articles
    where id = new.article_id and website_id = new.website_id
      and status in ('draft', 'in_review', 'rejected')
    for share;
  if not found then
    raise exception 'The article is no longer editable.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function public.check_image_position_editable() from public, anon, authenticated;
create trigger article_images_position_editable
  before insert or update of focal_x, focal_y on public.article_images
  for each row execute function public.check_image_position_editable();
