# Featured image standup · 19 December 2026

**Completed** — Added web discovery, gallery and original image extraction, compression, crop and duplicate checks, and editor alternatives. Each website defaults to one additional search round and $0.05 per image attempt. The monthly image allowance is optional. The worker and editor share the existing AI cost ledger. Shutterstock stays off. The test marker is informational. Normal approval, scheduling and WordPress behavior continue.

**Samples** — The isolated migration 81 run used four short drafts based on public English and Arabic articles. Mongabay's snow leopard, Al Jazeera's Webb galaxies and NASA's Cosmic Cliffs reached review. The UN pollinator story stayed editable without an image. Twelve live Gemini calls cost an estimated $0.1123 before the new limits. After applying 82 locally, the three saved images passed approval in rolled-back transactions and produced WordPress preview payloads. No WordPress request was sent.

**Verification** — 357 Node tests, 19 isolated SQL suites and the PHP connector smoke test passed. SQL ran in PGlite with local Auth and Storage substitutes. The Webpack production build and project lint passed. Default Turbopack could not bind a local port. Default lint included two unrelated Alpine.js files under `.claude`. The new budget tests use simulated provider responses. A live Commons search returned candidates but some original downloads were rate limited.

**Next** — Apply migrations 81 and 82 in order before rolling out the dashboard and workers. Verify staging destinations, enable `web_test` and leave purchases disabled. At the default model prices the five-query Google reservation exceeds the per-image limit, so additional rounds use Commons with budgeted screening. Review test assets before public launch. See the [configuration and replacement guide](featured-images.md).

No remote migrations, live article edits, licence purchases or deployment settings changes were made.
