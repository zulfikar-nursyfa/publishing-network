# Publishing Network

Internal dashboard for running a network of WordPress news sites (English and Arabic) from one place: website management, editorial review and publishing, and AI-assisted drafting from approved sources.

| Part | Technology |
|---|---|
| Dashboard and backend | Next.js 16 (App Router, JavaScript) on Vercel |
| Database and login | Supabase (PostgreSQL, Auth, row level security) |
| Public websites | WordPress on SiteGround, published to through the REST API |
| Scheduling | Vercel Cron calling protected `/api/cron/*` routes |
| AI generation | Gemini API with resumable draft jobs, usage estimates and budget reservations |

## Email automation

Apply migrations [84](supabase/migrations/84_email_campaigns.sql), [85](supabase/migrations/85_optional_email_website.sql) and [86](supabase/migrations/86_email_language.sql) in order before deploying to Vercel. Administrators and super administrators can open **Administration → Email automation** at `/emails`. Composing and sending emails requires no website. Recipient names and addresses stay in the admin-only campaign record.

Choose **Email language** to write and preview English left to right or Arabic right to left. This sets the layout without translating your text. Test and campaign emails include a plain-text fallback. Emails queued before migration 86 keep their original plain-text format.

Verify `cosmoscreators.de` in Resend for `Cosmos Creators <contact@cosmoscreators.de>`. Production uses `APP_ENV=production`, Vercel's production environment, `CRON_SECRET` and `RESEND_API_KEY`. Set `CAMPAIGN_RESEND_API_KEY` only if the sending account differs from the alerts account. Preview and local deployments can save drafts but cannot send.

Paste addresses or upload UTF-8 CSV with an `email` column and optional `name` column. Each email supports up to 1,000 unique addresses. Use `{{name}}` in the subject or message when all recipients have names. **Send test to me** uses your dashboard account. To check scheduling, schedule a message addressed only to yourself a few minutes ahead in Cairo time.

Vercel runs `/api/cron/emails` every minute. **Send now** starts the same worker immediately. Each batch of up to 100 individual messages has its own retry key. The worker tries a batch up to three times, stopping at the selected cutoff or after 23 hours. Cancellation stops unclaimed batches. Check Resend for delivery, bounces or uncertain results before resending.

## Editorial quality rollout

Apply migrations 77 through 83 in order before deploying the dashboard. Migration 77 extends the featured image lock to articles on the same site and checks existing reuse on approval. It leaves existing articles and media intact. New uploads require 1200 × 675 pixels or larger. Automatic illustrations incur a visual screening call before attachment. Health Network research requires quote-backed evidence from two independent publishers after one additional search and goes to human review.

Migration 78 adds a service-only image index. The featured-images cron checks up to 12 stored originals every five minutes, prioritizing approved articles. It records whether each image meets the size requirement and saves its visual fingerprints without editing images, jobs, articles or approval status. Unreadable files retry after an hour. Exact duplicate checks work immediately. Similarity coverage grows as the scan finishes. URL-only images can be compared only by URL.

Migration 79 checks new uploads, stored alternatives and generated images again when they are attached. Concurrent drafts compete for the same photo across all sites and languages. The second draft retries with another image. Rejected files and visual matches are excluded on subsequent attempts for the same draft. **Reject and replace** removes the chosen image and queues image selection in one transaction for an editable automated article that has never been published. **Remove image** still removes it without requesting an alternative. If no alternative passes image checks, an editor can upload a replacement.

Migration 80 requires a featured image for new review submissions, including manual articles. It leaves existing articles and jobs untouched. If screening exhausts the available choices, the verified text is saved as a draft. A site or network budget limit keeps the job queued at the same image step. The worker can retry after five minutes without consuming an attempt or discarding a pending illustration.

Apply migrations 81 through 83 together for featured image discovery and per-website image budgets. Migration 82 removes the temporary test-image restriction in 81. Test images can reach the configured WordPress destination through normal approval and scheduling. Follow the [configuration, inventory and rollback guide](docs/featured-images.md). Use `FEATURED_IMAGE_MODE=web_test` for isolated internal testing. Unset or `legacy` preserves the existing selection flow. Shutterstock requires explicit purchase enablement.

Legacy automatic selection considers up to eight source URLs in batches of four. It screens up to four distinct photos together, showing the original and its wide and square crops. If another article takes a photo during selection, the worker remembers the conflict when retrying.

Draft, in-review and approved article pages show the same featured image checks used at approval and before a WordPress write. Replace a flagged image or re-check an untouched automated draft. For an approved article, return it to draft first and approve it again after the correction. Already live posts can still be reconciled. Direct approval of manual articles and syndicated copies still permits an omitted image. Health Network drafting also checks non-private coverage under review, approved or published on other sites in the same network and language. The dashboard flags possible story duplicates on existing automated drafts and approvals for editorial review.

Install `wordpress/plugins/editorial-image-layout` separately on the affected WordPress sites. The plugin selects styles by theme and, for the shared business theme, by hostname. Clear site caches and check homepage cards and article pages at mobile, tablet and desktop sizes. Deactivate the plugin to restore theme defaults. It never rewrites posts or media.

## What exists today

- **Login and permissions:** invitation-only Supabase Auth with super administrators (who alone change roles and remove users), administrators and editors; editors only see their assigned websites. Enforced in server code *and* in row level security.
- **Websites:** WordPress connection and test, branding, publishing times (Cairo by default), automation mode, AI spending limit, niche, editors, categories synced with WordPress.
- **Niches and sources:** 15 niches, each with shared sources, writing guides and category templates per language. Categories copy without overwriting website edits; websites can disable niche sources and add their own.
- **Story inbox:** new stories from source feeds every 30 minutes; editors select the ones worth covering, with optional automatic selection (off by default). URL and English/Arabic title matching suppress duplicate coverage across feeds.
- **AI drafting:** selected stories run through web search, page collection (robots.txt and paywalls respected), research that prefers the official source, Gemini drafting, originality/language/source checks, AI verification and images, into the human review queue. Network settings can promote individual reviewer warnings into blocking draft checks (all off by default). Drafts wait for review unless an explicitly allowed auto-publish category passes every safeguard.
- **Images:** featured image per article with source and rights; AI illustrations (always labelled) and, where permitted, the source's own image.
- **Articles and publishing:** manual articles, review workflow, scheduling, automatic publishing slots, and retry-safe publishing to WordPress (lock, existing-post check, read-back confirmation).
- **Spending controls:** per-site and network AI limits, worst-case reservation before every AI call, estimated cost per call, AI spend per site (by step and per drafted article) and per article.
- **SEO:** SEO title, meta description, focus keyphrase and tags per article (AI-filled, editable), sent to Yoast SEO with the post; after publishing the live URL is checked for errors, noindex and canonical.
- **Auto-publish (off by default):** categories can allow automated articles to skip review in Automatic mode, but only when the draft is not sensitive, is corroborated, passed verification and has no warnings.
- **Traffic and search:** Google Analytics and Search Console numbers per website (last 28 days), pulled daily with a service account.
- **Search indexing and social posting:** the connector plugin tells Bing (IndexNow, which also covers Yahoo and DuckDuckGo) about every published or updated post and allows AI search bots in robots.txt. Live manual articles are posted to each website's own X account and subreddit, connected from Website settings (needs `X_API_KEY`/`X_API_SECRET` and `REDDIT_CLIENT_ID`/`REDDIT_CLIENT_SECRET`); each article is posted at most once per platform.
- **Unpublish and preview:** live articles can be taken down (the WordPress post becomes a draft and is reused when the corrected article is published again); every article has a preview of exactly what WordPress will receive.

Still pending: the multi-site cost forecast and WordPress themes.

## Repository layout

```
src/
  app/
    (dashboard)/          signed-in pages: overview, websites, articles, review, users, activity
    actions/              server actions (all writes go through here)
    auth/confirm/         invitation and password-reset link handler
    login/
    api/cron/             discover, queue, draft and publish cron routes
  lib/
    automation/           discovery, publishing slots and the AI draft pipeline (drafting/)
    ai/                   Gemini client and budgeted calls
    storage/              logo and article image files
    publishing/           publish flow (publish.js) and its Supabase store
    wordpress/            REST client and connection testing
    supabase/             user-scoped client (RLS) and secret-key admin client
    auth.js, audit.js, crypto.js, env.js, validation.js
  proxy.js                session refresh and sign-in redirect (Next.js 16 "proxy", formerly middleware)
supabase/
  migrations/             database schema, access policies, publication lock
  templates/              invitation and recovery email templates
wordpress/
  plugins/                connector plugin; sites install the zip from /api/connector/download and self-update
tests/                    unit tests (npm test)
docs/                     handoff, setup, automation pipeline, WordPress/SiteGround checklist, operations
```

## Getting started

1. `npm install`
2. Create or pick a Supabase project for staging, then apply the schema: see [docs/setup.md](docs/setup.md).
3. `cp .env.example .env.local` and fill in the values (`npm run gen:key` creates the encryption key).
4. `npm run create-admin -- you@example.com "Your Name"` and accept the emailed invitation.
5. `npm run dev` and open http://localhost:3000.
6. Prepare a WordPress site with [docs/wordpress-setup.md](docs/wordpress-setup.md), then use **Add website**.

Database setup and updates (applying only the missing migrations) are described in [docs/setup.md](docs/setup.md). Before committing: `npm run format`, `npm run lint`, `npm test`, `npm run build`.

### Connector maintenance

Apply migration 76 before deploying the dashboard. Administrators manage updates in **Websites → Connectors**. The existing Vercel cron secret protects `/api/cron/connectors`. Every five minutes the worker picks up due work in groups of four. Each connected, unarchived website is checked every 12 hours. Failures retry after an hour and interrupted claims expire after six minutes. Pausing article automation does not pause connector maintenance.

Install the production dashboard ZIP once on sites that cannot update themselves to 2.4.0. Keep the native WordPress updater enabled. Managed updates require a regular, active plugin, an editor application password, HTTPS, direct file access and WordPress updates enabled. The connector verifies an expiring, site-specific signature and the SHA-256 digest before installing only its own package. The ZIP pins the public key derived from the dashboard credentials encryption key. Keep that key and the production dashboard URL stable. Changing either may require reinstalling the production ZIP. Keep the plugin header, PHP constant and dashboard required version in sync.
