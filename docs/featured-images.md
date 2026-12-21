# Featured image discovery

The setting applies to every website served by this deployment, including Health Network. Use **web_test** on internal staging only. Confirm every configured WordPress destination is suitable for test content. Existing installations default to **legacy**. No provider credentials belong in client code or a `NEXT_PUBLIC_` variable.

## Deployment order

1. Install the locked dependencies with `npm ci`. The new HTML extractor uses `htmlparser2`. Keep the existing application, Supabase Storage, Gemini, encryption and cron setup in [the README](../README.md) and [.env.example](../.env.example). Check model prices, site and network budgets and automation settings. Grounding and screening use the existing Gemini account and can incur costs.
2. Apply the numbered Supabase migrations through 80, then [81_image_discovery.sql](../supabase/migrations/81_image_discovery.sql), [82_image_budgets.sql](../supabase/migrations/82_image_budgets.sql) and [83_image_search_units.sql](../supabase/migrations/83_image_search_units.sql) in order before running the new app. Apply only outstanding migrations. Migration 81 adds provenance, purchase records, inventory and attachment checks. Migration 82 adds website limits, reservations and accounting and removes the temporary test-image approval restriction in 81. Migration 83 aligns worker and editor reservations with the search model’s billing unit. There is no stock branch migration to apply.
3. Roll out the app and cron workers together. No extra cron, queue, WordPress plugin or browser service is required for discovery.
4. Set server variables in the intended environment only. Restart the local server after editing `.env.local`, or redeploy that environment after changing Vercel settings. Check an English and an Arabic draft for subject, caption, crops, credit and dashboard and WordPress previews.

## Website costs

In **Websites → select a website → Settings → Featured image costs**, save the following settings individually for each website.

| Control | Default | Behavior |
| --- | --- | --- |
| Additional search rounds | 1 | Choose 0, 1 or 2 after initial candidates. Stop on success. |
| Per image (USD) | 0.05 | One selection attempt, including the brief, screening, paid searches, retries across leases and any illustration fallback. |
| Monthly image budget (USD) | Blank | Optional additional website limit. Blank keeps the existing website and network limits. The usage card shows the image subtotal. |

Both dollar limits accept zero to stop paid image calls. An explicit new selection or saved-image check starts a new attempt. An editor's search and confirmation share an allowance. A limit ends image selection with a warning so the text can be retained. Existing overall budget waits, approval rules and scheduling are unchanged. Legacy image calls also use the limits. Non-image calls do not consume the image allowance.

Reservations use the database model prices and maximum output tokens. The monthly subtotal includes charges since UTC month start and outstanding or uncertain reservations, even from previous months. Accounting begins with calls tagged by the updated workers. The limits control estimated spending at reservation time. Actual provider charges can differ. No Shutterstock charges are included.

Image search uses Gemini 2.5 Flash-Lite for projects with access to that model. [Google bills 2.5 grounding per prompt](https://ai.google.dev/gemini-api/docs/google-search), so migration 83 reserves one grounded prompt ($0.035 at the seeded price) plus input and maximum output tokens. Settlement counts successful requests conservatively as one prompt even when no links are returned. Other models retain their existing reservation units. Article research and the website’s screening model are unchanged.

When the image allowance cannot cover the search or the provider denies model access, the same round can use public WordPress.com topic feeds, previously discovered pages excluded for age and Wikimedia Commons. Only public subject terms go to search. The app fetches source pages and validates images independently. A public feed read never uses the configured WordPress connection. All paid screening still needs a reservation. Catalog availability, download restrictions and remaining budget affect results.

## Internal web testing

```dotenv
FEATURED_IMAGE_MODE=web_test
SHUTTERSTOCK_ENABLE_PURCHASES=false
```

Leave the four Shutterstock credentials unset. They are ignored in this mode. The worker tries public source, feed and evidence photos, then the configured number of targeted search rounds. Each tries Gemini grounding if affordable, with the public sources above as a fallback. Image search results never become article citations. There is no usage-rights filter or licence lookup. Restrictive or missing terms do not affect ranking. The stored credit comes from the source or publisher, with a hostname fallback. Web selections carry a separate internal marker and no invented licence. This setting does not grant publication rights.

On an eligible saved shared draft, in-review or rejected article, open **Featured image → Find alternatives**. Manual articles need a readable public source. Review the source, attribution, dimensions and crops. **Cancel** leaves the existing selection in place. **Use this image** rechecks the proposal, file, actor, site, article and image versions. A successful swap keeps the former selection as an option. Proposals expire after ten minutes. Reload after a stale result or uncertain save. **Reject and replace** is the separate existing action that removes the current selection immediately. A failed automatic search preserves verified text for editing. The worker can use a labelled conceptual illustration only for suitable subjects.

**The test marker is informational.** It does not restrict approval, copying, preview, scheduling, manual publishing or republishing. There is no hostname check. Articles can reach whichever WordPress destination is configured. Switching modes retains the marker. Replace test assets before connecting to a public site.

## Inventory and replacement

Run this read-only query under an account with the appropriate website access. A scoped editor sees only permitted rows. Use an authorized network-wide account for a full inventory.

```sql
select website_id, article_id, id as image_id, role, status, provider_asset, source_url
from public.outstanding_test_images
order by website_id, article_id, role;
```

The view includes the durable marker and the exact legacy warning `INTERNAL TEST ONLY. Replace before launch. Publication rights not cleared.` in credit, licence, caption or alt text. Check the 11 previously identified files against the inventory in the target database. That count has not been verified against live data.

- For each featured or inline test image open `/articles/<article_id>` on its website. Return an approved article to draft first. Handle live posts through the usual editorial correction process. The migration never unpublishes a post.
- Upload a different owned or appropriately licensed original with accurate credit, source, licence, caption and alt text, or select a verified licensed alternative after the stock switch. Replace any old warning text on the new file with its actual metadata. Check crops, run the saved image check, review and approve again. Editing credit, changing mode and reusing the same stored bytes do not clear the marker.
- Re-run the query. Resolve all active featured and inline rows before release. Retained options remain listed. Keep test options out of public articles.

## Shutterstock later

Set the four values using the environment's secret manager. With purchases disabled the pipeline stops before stock calls and gives an editor warning. Change the last value to `true` only when licensed use and automatic charges are authorized.

```dotenv
FEATURED_IMAGE_MODE=shutterstock
SHUTTERSTOCK_CONSUMER_KEY=<consumer-key>
SHUTTERSTOCK_CONSUMER_SECRET=<consumer-secret>
SHUTTERSTOCK_API_TOKEN=<oauth-access-token>
SHUTTERSTOCK_SUBSCRIPTION_ID=<subscription-id>
SHUTTERSTOCK_ENABLE_PURCHASES=false
```

Confirm your subscription supports image licensing and re-downloads. Check the [Shutterstock API reference](https://api-reference.shutterstock.com/) for image search, licensing, license history and download permissions, including `licenses.create`, `purchases.view` and `licenses.view`. Search uses the consumer credentials. Licensing and re-download use the bearer token. Costs come from the stock subscription separately from Gemini budgets. With purchases enabled an automated job can buy its selected photo. An editor must choose **Buy licence and use image**. Watermarked previews are for screening only. The downloaded original must pass validation and screening again. Stock mode never calls the web test provider.

A global reservation protects each provider asset, with one reservation per provider and article. This intentionally blocks a second automatic purchase even after rejection or a failed save. If the response was lost, a receipt ID was omitted, or a final download failed, have an authorized operator check the transaction against the vendor's licensing history. Inspect only the necessary fields using a service account.

```sql
select website_id, article_id, provider, asset_id, status, license_id, created_at
from public.image_acquisitions
order by created_at desc;
```

A reserved row can represent an uncertain charge. Never delete a reservation or repeat a purchase to resolve uncertainty. A worker can resume a confirmed licence with a returned ID when the plan permits re-download. Otherwise reconcile manually and use a verified licensed original through the normal upload flow. The editor search stops on an existing reservation. The adapter stores no signed download URL.

## Rollback

```dotenv
FEATURED_IMAGE_MODE=legacy
SHUTTERSTOCK_ENABLE_PURCHASES=false
```

Restart or redeploy the same app. Keep migrations 81 through 83. Unset mode also selects legacy. A paused discovery switching to another provider discards its pending candidates and retains rejection history. Switching back to legacy during discovery leaves a warning for manual selection. Already saved files retain their provenance. Outstanding purchase records survive mode changes. Unknown modes produce a warning.

## Limits and verification

- [Provider registration](../src/lib/images/providers.js), [limits and candidate validation](../src/lib/images/candidate.js) and [orchestration](../src/lib/images/pipeline.js) are separate. Discovery processes up to eight candidates per round, four choices at a time, four variants per photo and four additional pages per search. A public fetch phase has a 14-second deadline, 24 requests and 48 MiB total, including robots and redirects. Each download is capped at 8 MiB. Public HTTPS, DNS, login, robots and paywall checks still apply.
- Sharp checks single-frame JPEG, PNG or WebP up to 25 million pixels. Final images need at least 1200 × 675 pixels within the existing 3 MB upload limit. Positioning uses the same percentages as the dashboard. Discovery checks the model’s subject bounds against 16:9, square and 4:3 crops. It adjusts the position when possible and rejects a photo if no single position works. Saved image checks evaluate the editor’s position without moving it. A model can misidentify the subject or its bounds. URL-only legacy records have no visual coverage until pixels are available. Review subject identity, context, clinical implications and crops manually.
- Run `npm test` for offline worker, provider, editor, publishing and editorial fixtures. Run the [discovery](../tests/image-discovery.sql) and [budget](../tests/image-budgets.sql) SQL suites on a disposable database through 83. Both roll back their fixtures. Synthetic images and mocked model decisions exercise pipeline behavior, not real photo relevance. Validate real search quality and account-specific stock responses separately before enabling production use.
