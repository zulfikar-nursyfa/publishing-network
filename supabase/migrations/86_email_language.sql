-- Keep legacy campaigns null so retries use their original plain-text payload.
alter table public.email_campaigns add column language public.site_language;
