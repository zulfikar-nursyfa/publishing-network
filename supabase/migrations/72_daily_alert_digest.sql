-- Cairo date of the last 20:00 cutoff processed by the daily issue digest.
alter table public.network_settings
  add column daily_alerts_checked_through date;
