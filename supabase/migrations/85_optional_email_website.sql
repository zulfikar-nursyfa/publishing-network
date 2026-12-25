alter table public.email_campaigns alter column website_id drop not null;

-- Keep the archive safeguard for previously scheduled, site-specific campaigns.
create or replace function public.claim_email_campaign(target uuid default null)
returns setof public.email_campaigns language sql set search_path = '' as $$
  with candidate as (
    select c.id, w.archived_at
    from public.email_campaigns c left join public.websites w on w.id = c.website_id
    where (target is null or c.id = target) and c.due_at <= now() and c.scheduled_for <= now()
    order by c.due_at, c.id limit 1 for update of c skip locked
  )
  update public.email_campaigns c
  set status = 'sending', lease = gen_random_uuid(), due_at = now() + interval '2 minutes',
      attempts = attempts + 1,
      last_error = case when candidate.archived_at is not null then 'Website archived' end
  from candidate where c.id = candidate.id returning c.*;
$$;
revoke all on function public.claim_email_campaign(uuid) from public, anon, authenticated;
grant execute on function public.claim_email_campaign(uuid) to service_role;
