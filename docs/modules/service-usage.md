# Service usage (Settings > Service usage)

Owner request 2026-12-09, after the Upstash free plan ran out: one page that shows, per outside service, how much of its plan we use this month, so the executives can decide on upgrades. Code: `apps/elevate/src/modules/service-usage/`, page `/settings/usage`.

## Who

- `usage.view`: Super Admin and Executive (read only). `usage.manage`: Super Admin (edit limits, type in figures). Everyone else gets a 404.

## Where each figure comes from (`catalog.ts` is the list; add a service there)

- **counted** by ELEVATE: emails sent from `ops.email_queue` (Resend or Brevo, whichever is the active provider; the other reads "not in use"), job runs (`ops.service_usage_counters`, added to in `trackJob`), database size (`pg_database_size`), file storage (`storage.objects`), call media (our Calls estimate).
- **api**: Upstash commands this month, read with a read-only management key (`UPSTASH_EMAIL`, `UPSTASH_API_KEY`, `UPSTASH_DATABASE_ID`). Without them the page asks for a typed figure.
- **manual**: a Super Admin types the figure from the vendor's dashboard (Vercel, Sentry, Supabase traffic, Jibble seats, GIF searches). The page shows who typed it and when. A typed figure for the month replaces the measured one.

## Rules

- Counts and sizes only. Nothing from inside a service, no keys in the page, audit rows or logs (audit carries the numbers and `service.metric` only).
- Limits are DEFAULTS from the vendors' public pricing, written 2026-12; vendors change free plans silently, so a Super Admin can edit any limit and warning level, and each service shows when it was last compared. The page never enforces or switches anything off.
- Status: under the warning level (default 80%) is fine; at the warning level, or a month projected to end over the limit (needs 2 full days of data), is "getting full"; at 100% is "over".
- Each viewing keeps the month's highest measured figure in `ops.service_usage_entries` (`kind = 'snapshot'`) so earlier months stay readable. No new scheduled job.
- A counter write failing never breaks the job being counted (`bumpCounter` swallows errors). Inngest's own dashboard counts steps too and can read higher than our run count; type its figure in to override.
- Adding a metric: add it to `catalog.ts`, and if it is measured, a collector in `collectors.ts` and a case in `read()` in `service.ts`.
- Plans (owner, 2026-12-09): **Supabase and Vercel are on Pro**; the rest are assumed free. On a paid plan, going past the included amount is billed, not blocked, so "over" there means extra spend. Pro defaults: Supabase 8 GB database disk, 100 GB files, 250 GB traffic; Vercel 1 TB transfer. Vercel's Pro function-call allowance was not confirmed (1M kept as a default, flagged on the card).
