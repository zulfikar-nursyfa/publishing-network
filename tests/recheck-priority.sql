-- Run against a disposable database with migrations through 70 applied. Fixtures roll back.
begin;

insert into public.websites (id, name, slug, domain, automation_mode, automation_paused) values
  ('10000000-0000-4000-8000-000000000701', 'Draft site', 'draft-site', 'draft.test', 'review', false),
  ('10000000-0000-4000-8000-000000000702', 'Review site', 'review-site', 'review.test', 'review', false);
update public.network_settings set automation_paused = false;

insert into public.articles (id, website_id, title, status) values
  ('20000000-0000-4000-8000-000000000702', '10000000-0000-4000-8000-000000000702', 'Ready for re-check', 'in_review'),
  ('20000000-0000-4000-8000-000000000703', '10000000-0000-4000-8000-000000000702', 'Re-check backoff', 'in_review');

insert into public.story_candidates (id, website_id, title, url, fingerprint, status) values
  ('30000000-0000-4000-8000-000000000701', '10000000-0000-4000-8000-000000000701',
    'Older draft', 'https://draft.test/story', 'draft', 'selected'),
  ('30000000-0000-4000-8000-000000000702', '10000000-0000-4000-8000-000000000702',
    'Ready for re-check', 'https://review.test/ready', 'ready', 'used'),
  ('30000000-0000-4000-8000-000000000703', '10000000-0000-4000-8000-000000000702',
    'Re-check backoff', 'https://review.test/backoff', 'backoff', 'used');

insert into public.jobs (id, website_id, story_id, article_id, step, run_after, created_at, updated_at) values
  ('40000000-0000-4000-8000-000000000701', '10000000-0000-4000-8000-000000000701',
    '30000000-0000-4000-8000-000000000701', null, 'collect', now(), now()-interval '1 day', now()-interval '1 day'),
  ('40000000-0000-4000-8000-000000000702', '10000000-0000-4000-8000-000000000702',
    '30000000-0000-4000-8000-000000000702', '20000000-0000-4000-8000-000000000702',
    'recollect', now(), now(), now()),
  ('40000000-0000-4000-8000-000000000703', '10000000-0000-4000-8000-000000000702',
    '30000000-0000-4000-8000-000000000703', '20000000-0000-4000-8000-000000000703',
    'reverify', now()+interval '5 minutes', now()-interval '2 days', now());

do $$
declare
  worker uuid := gen_random_uuid();
  claimed public.jobs;
begin
  select * into claimed from public.claim_draft_job(worker);
  if claimed.id is distinct from '40000000-0000-4000-8000-000000000702'::uuid then
    raise exception 'An eligible re-check should take priority over an older draft on another site';
  end if;

  select * into claimed from public.claim_draft_job(gen_random_uuid());
  if claimed.id is distinct from '40000000-0000-4000-8000-000000000701'::uuid then
    raise exception 'A draft should run while re-checks have an active lease or are in backoff';
  end if;
end;
$$;

rollback;
