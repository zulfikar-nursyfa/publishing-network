create or replace view public.slot_attention with (security_invoker = true) as
select s.website_id,
  count(*) as total,
  count(*) filter (where s.status = 'failed') as failed,
  count(*) filter (where s.status = 'skipped') as skipped
from public.publish_slots s
join public.websites w on w.id = s.website_id
where s.status in ('skipped','failed') and w.archived_at is null
  and (s.slot_at at time zone w.timezone)::date = (now() at time zone w.timezone)::date
group by s.website_id;
