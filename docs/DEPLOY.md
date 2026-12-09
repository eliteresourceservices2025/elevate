# Deploying ELEVATE, Safe Voice and ELEVATE Learn (first go-live walkthrough)

One GitHub repository, **two Vercel projects**: ELEVATE (`apps/elevate`) and Safe Voice (`apps/safe-voice`), one Supabase project, and a few small services. Follow the parts in order. Nothing here needs real people's data until Part 8.

**Free tiers.** This walkthrough works on Vercel Hobby and Supabase Free for a demo to the team. Know the limits (Part 9) and upgrade both to Pro **before any real data goes in**.

## Part 0. Decide first

- **Addresses.** Vercel gives free addresses like `elevate-xyz.vercel.app`; that is fine for the demo. For real use, pick a domain and two subdomains (for example `elevate.<domain>` and `voice.<domain>`). A domain is also needed to send email (Part 3).
- **Passwords and keys** go in the password manager, never in chat, git or screenshots.
- **Never put real people's data into anything but the production project.** Use the demo with fake or test accounts only.

## Part 1. Supabase (the production project)

1. supabase.com > New project. Region **Singapore**. Save the database password.
2. **Project Settings > API:** copy the project URL, the publishable (anon) key and the secret (service role) key.
3. **Project Settings > Database > Connection string:** copy two strings (replace the password):
   - the **transaction pooler** (port 6543): this is `DATABASE_URL` for the app;
   - the **session pooler** (port 5432): this is `DATABASE_URL_DIRECT` for migrations. (The plain "direct" host is IPv6 only; the session pooler works from any network.)
4. **Authentication:**
   - Providers: Email on (confirm email on, minimum password length 12) and Google (Part 3).
   - Multi-factor: TOTP on.
   - URL configuration: **Site URL** = the ELEVATE address; Redirect URLs: `<elevate address>/auth/callback` and `<elevate address>/auth/confirm`.
   - Email templates: paste `supabase/templates/confirmation.html` (Confirm signup) and `recovery.html` (Reset password).
   - **SMTP:** Supabase's built-in email sends only a few messages an hour. Set custom SMTP to Brevo (Part 3; host `smtp-relay.brevo.com`, port 587, the SMTP login and key) before inviting more than a couple of people.
5. **Run the migrations** from your computer. In PowerShell, in the repository folder, set the connection in this window only (it overrides `.env.local`, which stays untouched), then run:

   ```powershell
   $env:DATABASE_URL_DIRECT = "<the session pooler string>"
   pnpm db:migrate
   ```

   It should end with "migrations applied successfully". Close the window afterwards.
6. **Turn on the sign-up guard.** Authentication > Hooks > **Before User Created** > choose the function `private.before_user_created`. Until this is on, nobody can sign up.
7. **Create the storage buckets** (same window, with the production URL and secret key):

   ```powershell
   $env:NEXT_PUBLIC_SUPABASE_URL = "<project url>"
   $env:SUPABASE_SECRET_KEY = "<secret key>"
   pnpm storage:setup
   ```
8. **Data API:** make sure the app schemas (`core`, `docs`, `time`, `talent`, `ops`) are **not** exposed in Settings > API.
9. **Safe Voice database roles.** In the SQL editor run (two different long random passwords, saved in the password manager):

   ```sql
   ALTER ROLE safevoice_app LOGIN PASSWORD '<long random password 1>';
   ALTER ROLE safevoice_handler LOGIN PASSWORD '<long random password 2>';
   ```

   Build their connection strings from the transaction pooler string, replacing the user name with `safevoice_app.<project-ref>` and `safevoice_handler.<project-ref>` and the password with the matching one.
10. **First Super Admin.** In PowerShell set `$env:SUPER_ADMIN_EMAILS = "you@yourcompany.com"` (plus the database string from step 5) and run `pnpm db:bootstrap`. This creates invitations only. You sign up with that email after deploying (Part 6). The value may hold several emails separated by commas, but **only the first of them to sign up becomes Super Admin** (the app promotes one while no Super Admin exists); the others sign up as ordinary Employees and the Super Admin gives them roles in Settings.

**Do not run `pnpm db:seed` against this project.** It refuses remote databases on purpose.

## Part 2. Generate the secrets

Make these once and store every copy in the password manager. **Losing the encryption key or the pepper cannot be undone.**

```powershell
node -e "console.log('v1:' + require('crypto').randomBytes(32).toString('base64'))"   # FIELD_ENCRYPTION_KEYS (a NEW key, not the one from your laptop)
node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"           # SAFEVOICE_PEPPER (never change it later)
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"              # CRON_SECRET
```

## Part 3. Other services

- **Upstash** (upstash.com): create a Redis database in Singapore; copy the REST URL and token. Create a **second** database for Safe Voice if you can (so its rate limits are separate).
- **Inngest** (inngest.com): create an app; copy the **event key** and **signing key**. After the first deploy, register `https://<elevate address>/api/inngest` in the Inngest dashboard (Part 6).
- **Brevo** (brevo.com, the default sender): authenticate the sending subdomain (for example `mail.<ERS domain>`, it gives you DNS records), then create an SMTP key under SMTP & API > SMTP (the SMTP key, not the API key). Free plan: 300 emails a day. **Resend** (resend.com) still works as the alternative (`EMAIL_PROVIDER=resend`): add and verify a sending domain (it gives you DNS records). Create a sending-only API key. Without a verified domain it can only email yourself. Use the same Resend account's SMTP details in Supabase (Part 1, step 4).
- **Google sign-in** (console.cloud.google.com): an OAuth client of type Web with the authorized redirect URI `https://<project-ref>.supabase.co/auth/v1/callback`; paste its client ID and secret into Supabase > Authentication > Providers > Google. (Calendar for interviews uses a second client, `docs/SETUP.md` 6b: optional for the demo.)
- **Sentry**: optional for the demo. Do not turn on anything that sends personal data.

## Part 4. Vercel project 1: ELEVATE

1. vercel.com > Add New > Project > import the GitHub repository.
2. **Root Directory:** `apps/elevate`. Framework: Next.js. Leave "Include files outside the Root Directory" **on**. **Node.js Version: 24.x** (Settings > General).
3. **Environment variables** (Production). Mark secrets Sensitive:

   | Name | Value |
   | --- | --- |
   | `NEXT_PUBLIC_APP_URL` | the ELEVATE address (with https) |
   | `NEXT_PUBLIC_APP_NAME` | ELEVATE |
   | `NEXT_PUBLIC_SUPABASE_URL` | project URL |
   | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | publishable key |
   | `SUPABASE_SECRET_KEY` | secret key |
   | `DATABASE_URL` | transaction pooler string (port 6543) |
   | `FIELD_ENCRYPTION_KEYS` | the new `v1:...` key |
   | `ELEVATE_ENV` | `production` (Production only, never Preview) |
   | `EMAIL_PROVIDER` (`brevo`), `BREVO_SMTP_LOGIN`, `BREVO_SMTP_KEY` (or `RESEND_API_KEY` for Resend), `EMAIL_FROM`, `EMAIL_REPLY_TO` | from Brevo; a monitored address, not no-reply |
   | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | from Upstash |
   | `FALLBACK_REDIS_REST_URL`, `FALLBACK_REDIS_REST_TOKEN` | optional: the backup Redis for when Upstash is over its free quota (`ops/redis-fallback/README.md`). Without it, Postgres counters take over |
   | `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY` | from Inngest (leave `INNGEST_DEV` empty) |
   | `CRON_SECRET` | the random value |
   | `SUPER_ADMIN_EMAILS` | the email(s) you invited in Part 1, step 10 (the app checks this at first sign-in; without it nobody becomes Super Admin) |
   | `SAFEVOICE_HANDLER_DATABASE_URL` | the `safevoice_handler` string |
   | `NEXT_PUBLIC_SAFEVOICE_URL` | the Safe Voice address (set after Part 5, then redeploy) |

   Optional addresses (each has a built-in default, set only to change it): `CAREERS_EMAIL` (where people write with questions about applying, shown on the careers page footer; default `elitetsp@ersva.com`) and `SUPPORT_EMAIL` (where Contact support and the sign-in screen's "Trouble signing in?" point; technical trouble only; default is the technical support address).

   Optional: `NEXT_PUBLIC_LEARN_URL` (the ELEVATE Learn address, Part 5b; without it the HIPAA training page says it is not available).

   Not needed on Vercel: `DATABASE_URL_DIRECT`, any `JIBBLE_*` (add `JIBBLE_ACCESS_TOKEN` only when a team is ready for it), `GOOGLE_*` (only for interview calendars), `TALENTHR_API_KEY` (used from your own computer, Part 8).
4. Settings > Deployment Protection: keep Vercel Authentication on for **Preview** deployments.
5. Deploy.

**Region.** `apps/elevate/vercel.json` and `apps/safe-voice/vercel.json` run both apps in Singapore (`sin1`), next to the Supabase project. Do not remove this: Vercel's default is Washington, and every database call from there to Singapore costs about 0.2 seconds, which made the dashboard take ten seconds. If you chose a different Supabase region, change `sin1` to the nearest Vercel region (Settings > Functions shows the list).

**Cron.** `apps/elevate/vercel.json` calls the backstop every 15 minutes (Vercel Pro). On the free Hobby plan only a daily schedule is accepted, so the deploy would be refused: if you ever drop back to Hobby, change it to `0 13 * * *`. The jobs themselves run on Inngest.

## Part 5. Vercel project 2: Safe Voice

1. Add New > Project > import the **same** repository again.
2. **Root Directory:** `apps/safe-voice`. Node 24.x (24.22.1 or newer).
3. Environment variables (Production), all Sensitive:
   - `SAFEVOICE_DATABASE_URL`: the `safevoice_app` string;
   - `SAFEVOICE_PEPPER`: the pepper (never change it);
   - `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`: without these (and without `FALLBACK_REDIS_REST_*`), production refuses every request on purpose. The optional `FALLBACK_REDIS_REST_URL` and `FALLBACK_REDIS_REST_TOKEN` (same backup Redis as ELEVATE's) keep Safe Voice limiting when Upstash is over its quota.
   It needs nothing else, and none of ELEVATE's secrets.
4. **Privacy settings (cannot be set from code):** in this project add no Web Analytics, no Speed Insights, no log drains and no Sentry; set log retention to the shortest available. See `docs/SETUP.md` 14b.
5. Deploy. Copy its address into ELEVATE's `NEXT_PUBLIC_SAFEVOICE_URL` and redeploy ELEVATE.
6. Optional: Settings > Git > **Ignored Build Step** on each project so a change to one app does not rebuild the other.

## Part 5b. Vercel project 3: ELEVATE Learn (HIPAA training)

Do this **after** migration 0054 is applied to the production database (the `learn` schema and the `learn_app` role come from it). Learn needs ELEVATE to be deployed with the same migrations, because the sign-in handoff writes a token into `learn.launch_tokens`.

1. **Database role.** In the Supabase SQL editor (one long random password, saved in the password manager):

   ```sql
   ALTER ROLE learn_app LOGIN PASSWORD '<long random password>';
   ```

   Build the connection string from the transaction pooler string (port 6543), replacing the user name with `learn_app.<project-ref>` and the password with the one above. This is `LEARN_DATABASE_URL`.
2. **Vercel:** Add New > Project > import the **same** repository again. Name it `elevate-learn`.
3. **Root Directory:** `apps/learn`. Framework: Next.js (detected). Node 24.x (24.22.1 or newer). Leave "Include source files outside of the Root Directory" on. `apps/learn/vercel.json` already pins the Singapore region.
4. **Environment variables** (Production; mark the first two Sensitive). `NEXT_PUBLIC_*` values are baked in at build, so set them **before** the first deploy:
   - `LEARN_DATABASE_URL`: the `learn_app` string;
   - `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`: ELEVATE's can be reused (the keys are prefixed `learn:`); without them production refuses every handoff on purpose;
   - `NEXT_PUBLIC_ELEVATE_URL`: the ELEVATE address with https and no trailing slash, for example `https://elevate.eliteresourceservices.com`.
   Learn needs nothing else, and none of ELEVATE's secrets. There is no session secret.
5. **Deploy**, then Settings > Domains > add `learn.eliteresourceservices.com`. At the DNS host add the record Vercel shows (a CNAME for `learn`). Wait for the certificate.
6. **Tell ELEVATE where Learn is:** in the ELEVATE project add `NEXT_PUBLIC_LEARN_URL` = `https://learn.eliteresourceservices.com` (Production), then **redeploy ELEVATE**. Until then the HIPAA training page says it is not available yet. Removing the variable and redeploying is the switch that turns Learn off.
7. **Check:** sign in to ELEVATE, open **HIPAA training** in the menu, press **Open HIPAA training**. You should land on Learn saying "Hello, <your name>" and "You have no training assigned yet". Sign out of training: you return to ELEVATE.
8. Optional: Settings > Git > **Ignored Build Step**, and Deployment Protection (Vercel Authentication) on Preview, as for the other projects. Add no Web Analytics or log drains to Learn: it shows people's names.

9. **Migrations 0054 and 0055 must both be applied** before ELEVATE is deployed with the Training page and the new jobs (0055 adds the client setting "works with patient information", default on, and the reminder and sync tables). After deploying, press **Sync** in Inngest so the four new jobs (`learn-assign`, `learn-remind`, `learn-sync`, `learn-purge`) are registered.
10. **Load the course** (after counsel and the Privacy Officer have read it: `docs/learn/06-testing-and-review.md`). From your computer, with `DATABASE_URL_DIRECT` for production in `apps/elevate/.env.local`:

   ```powershell
   pnpm learn:publish                     # saves it as a draft (safe to repeat)
   pnpm learn:publish --publish --reviewer <email of the reviewer> --counsel-date 2026-MM-DD
   pnpm learn:assign --email <person> --track full     # until the HR Training page exists
   ```

   Publishing freezes that version. Changing the text later means saving a new version.

If the page says "Your sign-in link expired" straight away: check `NEXT_PUBLIC_ELEVATE_URL` matches the ELEVATE address exactly (scheme and host), then look at the Learn project's function logs for `handoff failed: learn:<code>` (`token_invalid` = used, expired or never issued; `inactive` = the account is deactivated; a PostgresError = `LEARN_DATABASE_URL` or the role password is wrong).

## Part 6. First sign-in and checks

1. In Inngest register `https://<elevate address>/api/inngest`.
2. Open ELEVATE, **Sign up with the email you put in `SUPER_ADMIN_EMAILS`**, set up your authenticator. You land on the dashboard as Super Admin.
3. Settings > Roles and access: tick **Safe Voice handler** for at least two people.
4. Open the Safe Voice address, send a test report, then open it in ELEVATE under Safe Voice cases.
5. Settings > **Go-live checklist**: work through it. Settings checks describe the deployment you are looking at.
6. Test invitations: Settings > Invitations to a test email; confirm the email arrives (needs Part 3 SMTP) and the sign-up works.

## Part 7. Before anyone else uses it

- **Privacy notice and monitoring policy:** the seeded ones are draft placeholders and cannot be published. HR writes the real text (counsel to read it) and publishes. **Publishing the privacy notice stops everyone at an acceptance screen**, so do it when you are ready.
- **Backups:** the free Supabase plan has no automatic backups and pauses a project after a week of no use. Upgrade to **Pro** first, then do a restore test.
- Switch Vercel to Pro for company use (Hobby is for personal, non-commercial projects and has one seat).
- Custom domain on both projects, then update Supabase's Site URL and redirect URLs, ELEVATE's `NEXT_PUBLIC_APP_URL` and `NEXT_PUBLIC_SAFEVOICE_URL`.

## Part 8. Moving real data (only after Part 7)

Follow `docs/SETUP.md` section 15 and the go-live checklist: import people (Settings > Import), pull documents with `pnpm talenthr:pull` (set `ELEVATE_ENV=production` and the production connection in your PowerShell window the same way as Part 1), reconcile, sign off, then send invitations in waves.

## Part 9. Free-tier limits to know

- **Supabase Free:** no automatic backups, pauses after about a week of inactivity, small database and storage, strict limits on built-in auth email, some security options (such as leaked-password protection) are Pro only.
- **Vercel Hobby:** personal non-commercial use, one seat, daily cron only, shorter function time limits (large imports or PDF work may time out).
- **Brevo Free:** 300 emails a day. **Resend Free:** about 100 emails a day.
- **Inngest and Upstash free tiers** are enough for a demo and a pilot.

## Part 10. Deploying an update

A code change that comes with a new file in `apps/elevate/drizzle/` needs that migration applied to Supabase **before** the new code runs, or pages that read the new columns fail. In a PowerShell window (same as Part 1, step 5):

```powershell
$env:DATABASE_URL_DIRECT = "<the session pooler string>"
pnpm db:migrate
```

Then push and let Vercel deploy. Adding a column with a default is safe for the old code to run against for a few minutes, so this order (migrate, then deploy) is always the safe one.

## If something goes wrong

- A page takes many seconds or never finishes loading: check Vercel > Settings > Functions > Function Region is Singapore (sin1), the same place as the Supabase project (Part 4, "Region"). Then look at the request in Vercel > Logs for a timeout.
- "canceling statement due to statement timeout" in the Vercel logs: the database was busy or something held a lock. In the Supabase SQL editor run these and read the result before changing anything:

  ```sql
  -- what is running or waiting right now, longest first
  select pid, usename, state, wait_event_type, wait_event, now() - query_start as running_for, left(query, 120) as query
  from pg_stat_activity where datname = current_database() and state <> 'idle' order by query_start;

  -- who is blocking whom
  select blocked.pid as waiting_pid, left(blocked.query, 80) as waiting_query, blocking.pid as blocking_pid, left(blocking.query, 80) as blocking_query
  from pg_stat_activity blocked join pg_stat_activity blocking on blocking.pid = any(pg_blocking_pids(blocked.pid));

  -- how many connections, by state
  select state, count(*) from pg_stat_activity group by state;
  ```

  Also look at Supabase > Reports > Database (CPU, memory, connections). A free project has a small, shared CPU. If a connection shows `idle in transaction` for minutes it can be ended with `select pg_terminate_backend(<pid>);`.
- Build fails on Vercel: check the Root Directory and the Node version first.
- "Sign-ups are refused": the Before User Created hook is not on (Part 1, step 6).
- "Safe Voice cases: not connected": `SAFEVOICE_HANDLER_DATABASE_URL` is missing or wrong.
- Reports are refused (429) on Safe Voice: the Upstash variables are missing.
- No emails: custom SMTP or the Brevo (or Resend) sending domain is not verified yet.
- Anything about outages and recovery: `docs/RUNBOOK.md`.

## Releasing the Support desk (once)

In this order:

1. `pnpm db:migrate`
2. `pnpm storage:setup` (creates the private bucket `support-files`)
3. Deploy the app.
4. `pnpm support:carry-over` (preview: counts only), then `pnpm support:carry-over -- --apply`. It needs the environment's database URL and `FIELD_ENCRYPTION_KEYS`.
5. A Super Admin adds the support agents in Settings, Support desk.

Do steps 3 and 4 close together: between them the old open requests are not on any screen.

## Releasing Projects (once)

After the Support desk release, in this order:

1. `pnpm db:migrate` (the boards tables and their guards)
2. `pnpm storage:setup` (creates the private bucket `project-files`)
3. Deploy the app.

Check first that no other branch has taken the migration numbers 0182 and 0183; if one has, regenerate these on top of it.

## Releasing Projects calendar and templates (once)

After the Projects release:

1. `pnpm db:migrate` (the board templates table and its guard)
2. Deploy the app.

No new bucket, job or setting. Check first that no other branch has taken the migration numbers 0184 and 0185; if one has, regenerate these on top of it.

The Projects timeline needs nothing more: no migration, bucket or job. Deploy the app.
