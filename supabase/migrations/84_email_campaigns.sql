-- Admin-only recipient data. The server owns all writes, including dispatch state.
create table public.email_campaigns (
  id uuid primary key default gen_random_uuid(),
  website_id uuid not null references public.websites(id) on delete cascade,
  created_by uuid references public.profiles(id) on delete set null,
  subject text not null check (length(btrim(subject)) between 1 and 200 and subject !~ E'[\r\n]'),
  body text not null check (length(body) <= 20000),
  recipients jsonb not null check (jsonb_typeof(recipients) = 'array' and jsonb_array_length(recipients) <= 1000),
  recipient_count integer generated always as (jsonb_array_length(recipients)) stored,
  accepted_count integer not null default 0 check (accepted_count between 0 and jsonb_array_length(recipients)),
  status text not null check (status in ('draft','scheduled','sending','accepted','failed','cancelled')),
  scheduled_for timestamptz,
  expires_at timestamptz,
  due_at timestamptz,
  lease uuid,
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'sending') = (lease is not null)),
  check ((status in ('scheduled','sending')) = (due_at is not null)),
  check (status = 'draft' or (scheduled_for is not null and expires_at is not null
    and expires_at > scheduled_for and expires_at <= scheduled_for + interval '23 hours'
    and jsonb_array_length(recipients) > 0 and length(btrim(body)) > 0)),
  check (status <> 'accepted' or accepted_count = jsonb_array_length(recipients))
);
create index email_campaigns_due on public.email_campaigns(due_at) where due_at is not null;
create index email_campaigns_website on public.email_campaigns(website_id,updated_at desc);
create trigger email_campaigns_updated before update on public.email_campaigns
  for each row execute function public.set_updated_at();
alter table public.email_campaigns enable row level security;
create policy "email campaigns: admins read" on public.email_campaigns
  for select to authenticated using ((select public.is_admin()));
revoke all on public.email_campaigns from anon, authenticated;
grant select on public.email_campaigns to authenticated;
grant all on public.email_campaigns to service_role;

-- Both Send now and cron claim one batch. Recover abandoned leases with the same provider key.
create function public.claim_email_campaign(target uuid default null)
returns setof public.email_campaigns language sql set search_path = '' as $$
  with candidate as (
    select c.id, w.archived_at
    from public.email_campaigns c join public.websites w on w.id = c.website_id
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
