# Applicant pool, interview tracking and client share links (design, approved 2026-12-04)

## Context

HR keeps applicants in two Google Sheets and a Google Drive today:

- **"ELITE Initial"** has one tab per batch date. Columns: name, email, contact number, video resume/DISC, confirmed?, potential position, interviewer, source, system check. It also has an **Interview Schedule** tab (date, time, name, position, status PASS / no show / resched, remarks), shortlist and referral tabs, and the client directory.
- **"ELITE Applicant Sheet"** has these tabs:
  - **Pool**: date, VR, BSN/RN, SC, name, position, email, phone, location, offer rate, available?, date of the availability check, Client 1 to 7.
  - **Specialized Candidates**: phase, notes, bi-weekly email, system check notes, video resume, number of follow-ups, date.
  - **Active Hired** and **Not qualified / Withdrew**.
- **Drive** has a folder per client or role, then a folder per applicant holding the resume and video resume. HR sends that folder link to the client who is choosing a VA.

HR wants all of this inside ELEVATE:

- A pool HR can add to, edit, sort and page through.
- The statuses **Active pool, Pending VR, Pending portfolio, Pending system check, Application withdrew, Failed client interview**.
- Tracking of interviews, system checks, client interviews and follow-ups.
- Stored resumes and video resumes.
- A public ELEVATE link for a client that shows the chosen profiles.

### Decisions made with the user (2026-12-04)

| Topic | Decision |
|---|---|
| Consent | HR ticks a box recording that the applicant agreed (method and date). Nobody can be shared without it. |
| Client link | The client can view and pick: "Interview this person" or "Not a fit", with an optional note. HR is notified. No client account. |
| Video | Uploaded into ELEVATE in a private bucket and played in ELEVATE and on the link. |
| Interview tracking | Initial interviews, system checks, client interviews and follow-ups. |
| What the client sees | Everything: name, email, phone, location, resume, video. The link has a "show contact details" switch, on by default (my call). |
| Old sheets | Imported through a preview-then-apply screen. |
| Link life | 14 days. HR can extend or turn it off; every view is logged. |
| Pool page layout | **C**: a folder rail plus a sortable, paged table, with a card view toggle. |
| Client page layout | **2**: candidate list on the left, the open profile with video, resume and buttons on the right (stacked on phones). |
| Folders | Free names, optionally linked to a client. One applicant can be in several folders. |
| Access | HR Admin, Recruiter and Super Admin manage and share. Executives get a read-only view. |

## Approach

**My call: a new module `src/modules/talent-pool/`, in the `talent` schema.** It has its own applicant record and does not reuse `talent.candidates`.

Why not reuse candidates:
- `candidates` is shaped around the careers apply form: email is required, consent comes from the form, it holds one resume and is retention-driven.
- It has a check constraint (`candidates_pool_chk`) that ties `in_pool` to form consent.
- HR's pool people mostly come from Jobstreet, Facebook, referrals and email, need fields `candidates` doesn't have (VR, SC, BSN/RN, DISC, location, offer note, availability), and need several files.

The two are linked rather than merged:
- A pool record can carry `candidate_id` (nullable) pointing to a careers applicant.
- An application page gets an "Add to applicant pool" button. It calls a talent-pool service function, which reads the applicant through a new exported recruiting function (`candidateForPool(candidateId)`). The talent-pool module never writes recruiting tables (architecture rule 1).
- The old "talent pool" flag in recruiting stays as it is for now. Folding it into this module is a later clean-up, noted in the module notes.

## Data model (migration 0187_talent_pool.sql, RLS on every table, no public policies)

**`talent.pool_applicants`**
- **Identity:** id, full_name, email (unique on `lower(email)` among rows not archived and not anonymized; nullable, because a few sheet rows have none), phone, location.
- **Role and origin:**
  - `positions` (free text, for example "Med VA / Prior auth").
  - `source`: jobstreet, facebook, referral, email, careers_page, talenthr, indeed, linkedin, other.
  - `source_detail`, for example "Ref: Nica".
- **Status:** `status` (check constraint).
  - HR's six: active_pool, pending_vr, pending_portfolio, pending_system_check, withdrew, failed_client_interview.
  - Plus **hired** and **not_qualified** (my call: the sheets have "Active Hired" and "Not qualified" tabs, and the import needs somewhere to put those rows).
- **Checks and notes:**
  - `bsn_rn` (boolean) and `disc_done` (boolean).
  - `offer_note`: free text, because pay is free text only.
  - `available` (boolean or null) and `availability_checked_at`.
  - `notes` (plain text).
- **Consent:**
  - `consent_at`, `consent_by`, `consent_method` (phone, email, chat, in_person, careers_form) and `consent_expires_at`, which is `consent_at` plus `POOL_MONTHS`, 12 months. Counsel to confirm the length.
  - A check constraint keeps all consent columns set together or all empty.
- **Bookkeeping:** `candidate_id` (nullable), created_by, created_at, updated_at, archived_at, anonymized_at.
- VR and SC are **not stored as columns**. They are worked out from the files and from the latest system check.

**`talent.pool_status_history`** is append-only (trigger): applicant, from, to, by, note, at.

**`talent.pool_files`**
- applicant, `kind` (resume, portfolio, video), bucket, path, original name (display only), byte kind, size, sha256, `state` (pending, active, archived), uploaded_by, at.
- Every kind can have several active files, so one applicant can hold, for example, an older resume and a client copy.

**`talent.pool_folders`**: name (unique among active folders, plain), `client_id` (nullable, pointing to `core.clients`), created_by, archived_at.

**`talent.pool_folder_members`**: folder, applicant, added_by, added_at, removed_at. There is a partial unique index on active membership.

**`talent.pool_events`** (interview monitoring)
- applicant, `kind` (initial_interview, system_check, client_interview), starts_at (timestamptz), minutes, interviewer_user_id, client_id (client interviews only), location or link.
- `outcome`:
  - Any kind: scheduled, confirmed, no_show, rescheduled, cancelled.
  - Interviews: pass, fail.
  - System checks: sc_pass, sc_needs_upgrade, sc_mac.
- remarks, created_by.

**`talent.pool_event_history`** is append-only: every outcome change with who, when and the remark.

**`talent.pool_follow_ups`** is append-only: applicant, `about` (vr, portfolio, system_check, availability, documents, other), channel (email, sms, whatsapp, call), at, by, note. The list shows a count and the last date ("# of FF", "Final follow-up").

**`talent.pool_shares`**
- id, title, client_id (nullable) and client_label, `token_hash` (sha256, unique), `show_contact` (default true), message to the client (optional, plain), expires_at (default now + 14 days, at most 90), revoked_at, created_by, created_at, last_viewed_at, view_count.

**`talent.pool_share_items`**: share, applicant, position, sort order, and which files go with it (resume file id and video file id, chosen when the link is made).

**`talent.pool_share_responses`** is append-only; the latest answer counts:
- share, applicant, decision (interview, not_fit), note (at most 1,000 characters, plain), the name the person typed (optional), at.
- No IP or user agent is stored on the row.
- **The audit log is the exception.** `writeAudit()` records the IP and user agent of every request, outside visitors included. ELEVATE Sign outside signers are logged the same way. Leaving that out for the client link would mean changing `writeAudit()` or the audit table.

Files:
- Resumes and portfolios go in the existing private bucket `recruiting-docs` under `pool/<applicantId>/<uuid>.<ext>`: PDF or DOCX, up to 10 MB, judged by bytes (`sniffFileKind`).
- Videos go in a **new private bucket `applicant-videos`**: MP4 or WebM, up to **200 MB** (`MAX_POOL_VIDEO_BYTES`), checked by first bytes (`sniffVideoKind`).
- Add the bucket in `scripts/setup-storage.mts` and in `BUCKETS` in `modules/documents/storage.ts`.
- **The hosted Supabase file size limit must be at least 200 MB.** Note it in `docs/PRODUCTION-CHECKLIST.md`.

## Permissions (`talent-pool/permissions.ts` and rows in `tests/authz/matrix.test.ts`)

| Action | Super Admin | HR Admin | Recruiter | Executive | Team Lead / Employee |
|---|---|---|---|---|---|
| `pool.view` | all | all | all | all (read-only) | — |
| `pool.manage` (add, edit, status, files, folders, consent, archive) | all | all | all | — | — |
| `pool.interview` (events, outcomes, follow-ups) | all | all | all | — | — |
| `pool.share` (make, extend, revoke links; read responses) | all | all | all | view responses only, via `pool.view` | — |
| `pool.import` | all | all | — | — | — |
| `pool.erase` (privacy request: anonymize now) | all | all | — | — | — |

Every action begins with `requireUser()`, then `authorize()`, then Zod, and calls `writeAudit()` in the same transaction. Audit rows carry ids and counts, never notes.

## Pages (each a menu address; follows `PageHeader`, `PageContainer`, `TabNav`, `EmptyState`, `PagerLinks`)

**Sidebar:** add "Applicant pool" → `/talent-pool`, under Recruiting in `src/lib/nav.ts`, access `pool.view`.

**`/talent-pool`** (layout C, `PageContainer width="full"`)
- **Folder rail:** All, each folder with a count, New folder.
- **Filters:** search (name, email, phone), status, position, source, folder, VR yes/no, SC result, BSN/RN, available, consent missing.
- **Table:** sortable columns are name, position, status, VR, SC, last follow-up and date added. URL state through `nuqs`, paged with `PagerLinks`.
- **Card view:** toggled with `?view=cards`, showing a video thumbnail or "No video yet".
- **Below tablet width:** `<Table stack>`.
- **Bulk bar:** add to folder, set status, share with a client (opens the "New client link" dialog with the selection).
- **Header:** "Add applicant" opens a `FormDialog`. An "Import" link sits next to it.

**`/talent-pool/[id]`** (profile)
- Header with status and consent state.
- Tabs: Profile, Files (resume and portfolio previews, video player), Interviews and checks, Follow-ups, Shared with (which links and the client's answer), History.

**`/talent-pool/interviews`**
- Day-by-day schedule of initial interviews, system checks and client interviews.
- A date picker and kind filter. Times show in the viewer's zone with Manila alongside (`src/lib/time.ts`).
- Outcome buttons on each row (Confirmed, No show, Rescheduled, Pass, Fail, and SC results), each with an optional remark.

**`/talent-pool/shares`** and **`/talent-pool/shares/[id]`**
- A list of client links: client, count, expires, views and responses.
- The detail page has copy link, extend 14 days, turn off, the per-applicant client answers, and the view log.

**`/talent-pool/import`** (HR and Super Admin)
- Upload XLSX or CSV, then a preview grouped as new / matches an existing person (by email, or the last 10 phone digits) / needs a decision, then apply.
- Modelled on `docs/modules/schedule-import.md`:
  - The preview rows are one encrypted payload, wiped on apply, on discard and after 14 days.
  - Apply re-checks everything under a lock.
  - Headers are matched by known names: Name, Email, Contact Number, Potential Position or Position, Location, Source, VR, BSN/RN, SC, DISC, Offer Rate, Avail?, Date.
- **Imported people get no consent.** They cannot be shared until HR records it.
- Each sheet tab maps to a status chosen in the preview, for example "Not qualified / Withdrew" to not_qualified. Real sheets never go in the repo or tests.

**Public `/shared/[token]`** (layout 2)
- Added to `PUBLIC_PREFIXES` in `src/lib/route-access.ts`, with a test case.
- Branded ERS shell with `robots: noindex`, `Referrer-Policy: no-referrer`, `frame-ancestors 'none'` (`next.config.ts`).
- No cookies and no browser storage.
- Shows the candidate list, the video player, the resume shown in the page with a download button, details (contact only when `show_contact` is on), and "Interview this person" / "Not a fit" with an optional note and name.
- A link that is expired, turned off or unknown shows one neutral "This link is no longer available" page.

## Client link security (copy the ELEVATE Sign outside-signer pattern)

**Token**
- `randomBytes(32).toString("base64url")`. Only the sha256 is stored, as in `modules/signing/external-mail.ts` `newToken()` and `sha256()`.
- The full link is shown to HR once, at creation, with a copy button. A "new link" action rotates the token.

**Guard (`talent-pool/share-guard.ts`)**
- Modelled on `modules/signing/external-route.ts` `guard()`.
- Checks, in order: token format, per-IP limit (new `sharePublic` policy in `lib/rate-limit.ts`, fails closed in production), hash lookup, not revoked or expired, then a per-token limit keyed by `sha256(token)`.

**Routes** (under `/api`, which the proxy does not gate):

| Route | What it does |
|---|---|
| `GET /api/shared/[token]/resume/[fileId]` | Checks the file belongs to an item on that share. PDF inline; DOCX through `docxToPreviewBody` and `PREVIEW_HTML_CSP`. Built on a new actor-free `readPoolFileBytes()`. |
| `GET /api/shared/[token]/video/[fileId]` | 307 to a short signed playback URL (`createSignedPlayback`, as in `app/api/content/files/[id]/route.ts`). Audited only when the requested range starts at 0. |
| `POST /api/shared/[token]/respond` | Zod validation, rate limit, insert the response, then `notify()` the link's creator and HR with a relative link and no note text. |

**Audit:** every page open and file view writes `writeAudit({ actor: null, action: "pool.share_viewed" | "pool.share_file_viewed" | "pool.share_responded", targetType: "pool_share", targetId })`. `writeAudit()` adds the visitor's IP and user agent to these rows by itself (see Data model). View count and last view are updated on the share.

**Rules a share must meet**
- Making or extending a link refuses any applicant whose consent is missing or expired, or who is archived.
- Removing an applicant from a share, or archiving them, hides them on the live link at once.
- **HIPAA:** no client patient data is involved, but upload screens show the standard "never upload client records" warning.

## Jobs (Inngest, daily)

**`talent-pool-daily`**, 4:00 AM Phoenix, added to both `src/inngest/functions.ts` and `health/registry.ts`, wrapped in `track()`. It is plain, tested functions in `talent-pool/jobs.ts`:
- Remove pending uploads older than 24 hours (as `purgeOrphanContentFiles` does).
- Expire shares; nothing to delete.
- Wipe import previews older than 14 days.
- **Retention, off until HR switches it on**, like recruiting retention: archive then anonymize applicants whose consent expired more than 30 days ago and who are not hired, deleting their files through a queued storage deletion.

## Docs, help and repo notes

- New `docs/modules/talent-pool.md` with the module notes and hard rules.
- A short entry in the root `CLAUDE.md` "Module notes".
- `docs/RUNBOOK.md` entry for the job.
- Design record at `docs/superpowers/specs/2026-12-04-applicant-pool-design.md`, made from this plan.
- Help guides in `apps/elevate/content/help`:
  - "Add and organize applicants" (audience HR and recruiter).
  - "Share applicants with a client" (audience HR and recruiter).
  - Pictures via `pnpm help:shots`, with fake data.

## Build order (one branch, one PR per phase, test and review before each commit)

1. **Pool core.**
   - Schema, migration and permissions with matrix rows.
   - List page (folders, table, cards, sort, filters, pager) with add, edit, archive, statuses with history, consent, and folders.
   - "Add to applicant pool" from a recruiting application.
2. **Files.** Resume and portfolio upload with preview, and video upload and playback (three-step upload: request, browser upload, finalize). Add the bucket.
3. **Interview monitoring.** Events, outcomes with history, the schedule page, follow-ups, and the profile tabs.
4. **Client links.** Shares, the public page, guard, routes, responses, notifications and view log.
5. **Import from sheet.**
6. **Daily job, retention switch, help guides and docs.**

## Files to reuse

| Need | Existing code |
|---|---|
| Token link pattern | `modules/signing/external-mail.ts`, `external.ts`, `external-route.ts`, `app/sign/[token]/page.tsx`, `app/sign/layout.tsx` |
| Video | `modules/announcements/content-files.ts` (`requestVideoUpload`, `finalizeVideoUpload`, `cancelVideoUpload`, `purgeOrphanContentFiles`), `video-actions.ts`, `components/content-files-editor.tsx`, `app/api/content/files/[id]/route.ts` |
| Files | `modules/documents/files.ts` (`sniffFileKind`, `sniffVideoKind`), `storage.ts` (`DocumentStorage`, `BUCKETS`), `docx.ts` (`docxToPreviewBody`, `PREVIEW_HTML_CSP`), `modules/recruiting/resume.ts` (`openResume` pattern), `tests/integration/fake-storage.ts` |
| Lists | `modules/recruiting/applicant-filters.ts` (`parseApplicantFilters`), `components/bulk-bar.tsx`, `PagerLinks`, `<Table stack>` |
| Duplicates | `modules/recruiting/duplicates.ts` (phone match on the last 10 digits) |
| Import | `docs/modules/schedule-import.md` and its module (encrypted preview payload, apply under a lock) |
| Infrastructure | `lib/rate-limit.ts` (`POLICIES`, `allowRequest`, `clientIp`), `writeAudit` (`modules/audit/write.ts`), `notify()`, `POOL_MONTHS` and `addMonthsUtc` (`recruiting/constants.ts`) |

## Verification

- `pnpm lint && pnpm typecheck && pnpm test`. This covers:
  - Authz tests for all 6 roles on every new action.
  - Matrix rows.
  - The server-actions guard test.
  - A route-access test for `/shared`.
  - Zod validators.
  - Header matching for the import.
  - Token format.
  - A test that the share page and its routes write no cookies or browser storage.
- `pnpm test:integration` against real Postgres:
  - Unique email.
  - Consent constraint.
  - Append-only triggers on status history, event history, follow-ups and responses.
  - A share refuses applicants without consent.
  - Revoked and expired tokens fail.
  - A file from another share is refused.
  - Import apply is all-or-nothing.
  - Retention anonymizes.
- **Playwright happy paths:**
  - HR adds an applicant, records consent, uploads a resume and video, puts them in a folder and makes a client link.
  - The link opens signed out, the client clicks "Interview this person", and HR sees the notice.
  - Import a fixture XLSX with invented names.
- **Built app:**
  - `pnpm build`, then run the built app.
  - Check `/talent-pool`, `/talent-pool/interviews` and `/shared/<token>` in the browser pane: console, network, a phone-width layout, and light and dark themes.
  - Screenshot proof.
- `pnpm storage:setup` locally to create `applicant-videos`.

## Open for later (not in this build)

- A passcode on client links.
- Clients picking interview slots.
- "Start hiring" from the pool into an opening and offer.
- Merging recruiting's old `in_pool` flag into this module.
