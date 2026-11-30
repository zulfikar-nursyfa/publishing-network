-- Automatic publishing keeps five attempts (one plus four retries), undoing the limit of 4 set in 54.
-- A person pressing Retry publishing is still not limited by the counter (claim_publication in 54).

alter table public.publications alter column max_attempts set default 5;
update public.publications set max_attempts = 5 where status <> 'succeeded';
