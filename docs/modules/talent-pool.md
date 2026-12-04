# Applicant pool (talent pool)

HR's pool of people to put forward to clients. It replaces the "ELITE Initial" and "ELITE Applicant Sheet" spreadsheets and the Google Drive folders HR used before. Design: `docs/superpowers/specs/2026-12-04-applicant-pool-design.md`. Build order: six phases, each with its own plan in `docs/superpowers/plans/`.

**Built (phase 1, 2026-12-04):** people, statuses with history, consent, folders, the list page (`/talent-pool`) and the profile (`/talent-pool/[id]`), archive and restore, erase for a privacy request, and "Add to applicant pool" from a careers application.

**Built (phase 2, 2026-12-04):** resumes, portfolios and video resumes on the profile (upload, preview in the page, download, play, archive), a Video column, a video filter and "Video ready" on the cards; erase removes the stored files.

**Built (phase 3, 2026-12-04):** initial interviews, system checks and client interviews with outcomes and their history, follow-ups, the day schedule (`/talent-pool/interviews`, menu item "Pool interviews"), and SC and follow-up columns on the list.

**Built (phase 4, 2026-12-04):** client links: HR ticks people and makes a link (`/shared/<token>`) that a client opens without an account, sees each person (video, resume, details) and answers "Interview this person" or "Not a fit"; HR is told, and manages links on `/talent-pool/shares`.

**Still to come:** import from the old sheets (phase 5), and the daily job with the retention switch (phase 6).

## Where things live

- Module: `apps/elevate/src/modules/talent-pool/`
  - `constants.ts` holds the statuses, sources, consent methods, `consentState()` and the limits.
  - `schema.ts` defines eight tables in the `talent` schema: `pool_applicants`, `pool_status_history`, `pool_folders`, `pool_folder_members`, `pool_files`, `pool_events`, `pool_event_history`, `pool_follow_ups`, `pool_shares`, `pool_share_items` and `pool_share_responses`.
  - `validators.ts`.
  - `service.ts` is server-only: the applicant lock, the in-transaction status change and the audit shape.
  - `actions.ts`.
  - `file-actions.ts` ("use server": request, finalize, cancel and archive a file) and `files.ts` (server-only: bucket and path, `openPoolFile`, erase helpers).
  - `interview-actions.ts` ("use server": schedule, change, record an outcome, log a follow-up), `interviews.ts` (server-only: the viewer's zone, who may interview, the erase step) and `interview-queries.ts` (a person's interviews and follow-ups, one day's schedule).
  - `share-actions.ts` ("use server": make, edit, extend, turn off, replace the secret, add and take off people), `shares.ts` (server-only: token and hash, eligibility, newest files, the erase step), `share-queries.ts` (links, one link, a person's links) and `share-public.ts` (server-only, no account: the guard, what the client sees, files, views and answers).
  - `filters.ts` parses the list address.
  - `queries.ts`.
  - `components/`.
- Migrations:
  - `0187_talent_pool.sql` creates the tables, checks and indexes.
  - `0188_talent_pool_guards.sql` adds triggers. `talent.pool_keep()` refuses deletes and id changes on applicants, folders and memberships. History is append-only through `talent.reject_change()`.
  - `0190_talent_pool_files.sql` and `0191_talent_pool_files_guards.sql`: the files table, and `talent.pool_files_keep()`, which allows a delete only of a pending row and never lets a file change its person, bucket, path or kind. `0192` keeps file states moving forward.
  - `0193_talent_pool_interviews.sql` and `0194_talent_pool_interviews_guards.sql`: the interview tables, and `talent.pool_event_keep()` (an event is never deleted and never changes its person, kind or creation) and `talent.pool_text_redact_guard(column)` (outcome history and follow-ups are append-only; the remark or note may be blanked only for an erased person).
  - `0195_talent_pool_erase_one_way.sql`: an erase cannot be undone.
  - `0196_talent_pool_shares.sql` and `0197_talent_pool_shares_guards.sql`: the link tables, `talent.pool_share_keep()` (a link is never deleted, keeps its maker, and stays off once turned off), `talent.pool_share_item_keep()` (only the order and a final removal of a person on a link change) and `talent.pool_texts_redact_guard(columns...)` (answers are append-only; their note and typed name may both be blanked only for an erased person).
- Pages: `src/app/(app)/talent-pool/page.tsx`, `[id]/page.tsx`, `interviews/page.tsx`, `shares/page.tsx` and `shares/[id]/page.tsx` ("Client links", a header button on the pool page, no menu item). The public page is `src/app/shared/[token]/page.tsx` with its own layout; its files and answers go through `src/app/api/shared/[token]/{resume/[fileId],video/[fileId],respond}/route.ts`. Files are served by `src/app/api/talent-pool/files/[id]/route.ts`. The menu item is "Applicant pool" under Recruiting.

## Access

| Action | Who |
|---|---|
| `pool.view` | Super Admin, HR Admin, Recruiter, Executive (read-only) |
| `pool.manage` (add, edit, status, consent, folders, files, archive) | Super Admin, HR Admin, Recruiter |
| `pool.interview` (schedule, change, outcomes, follow-ups) | Super Admin, HR Admin, Recruiter (Executives read them through `pool.view`) |
| `pool.share` (make and change client links) | Super Admin, HR Admin, Recruiter (Executives read links and answers through `pool.view`) |
| `pool.import` (phase 5) | Super Admin, HR Admin |
| `pool.erase` | Super Admin, HR Admin |

"Add to applicant pool" on a careers application also needs `recruiting.view`.

## Rules

- **Consent before sharing.**
  - HR ticks that the person agreed, and picks how (phone, email, chat, in person, careers form) and the day. The day must be a real calendar day, no more than 1 day ahead, and the agreement must still last past today (`consentDateProblem()`, judged in whole UTC days so the time of day never changes the answer). The date picker stops at the viewer's own today, in their time zone. It is stored at 12:00 UTC so the day reads the same in Arizona and Manila.
  - Consent lasts `POOL_MONTHS` (12) months. Counsel is to confirm the length.
  - A database check keeps the consent columns all filled or all empty.
  - Nobody can be shared with a client without valid consent. Imported people get no consent.
- **Edits never overwrite each other.** The edit form sends the `updatedAt` it loaded; a save after someone else changed the record is refused with "Someone changed this record. Reload and try again."
- **Statuses.** HR's six are Active pool, Pending VR, Pending portfolio, Pending system check, Application withdrew and Failed client interview. Hired and Not qualified are added for the old sheets' tabs. Every change writes a `pool_status_history` row, which is append-only. A bulk change skips people who already have the status, and audits each person it changes in that person's own transaction.
- **Archived people are read-only** until restored: editing, status, consent and withdrawal all say "Restore them first." Withdrawing consent that was never recorded is refused.
- **Availability:** the checked date moves when the answer changes, or when HR ticks "Asked about availability again today".
- **Nothing is hard-deleted.**
  - Archive hides a person and restore brings them back.
  - Removing a folder archives it.
  - Taking someone out of a folder sets `removed_at`.
  - **Erase** (privacy request, HR and Super Admin, type ERASE) works like this:
    - It blanks the name (to "Removed applicant"), contact details, notes and consent, and ends folder memberships.
    - It sets `anonymized_at`. An erased person is a 404 everywhere.
    - The careers link (`candidate_id`) is cleared and the status-history notes are blanked. Migration `0189_talent_pool_history_redact.sql` lets the history trigger allow that one change, and only for an erased person.
    - The status values stay, with no name or notes, so counts still add up.
- **Files** (resume, portfolio, video resume):
  - Three steps, so a large file never passes through a server request: `requestPoolFileUpload` checks the declared type and size and records a pending row with a one-time upload token; the browser uploads straight to storage; `finalizePoolFileUpload` checks the real type by the bytes and makes the row active. A failing file is removed with its row. Only the person who started an upload can finish or cancel it.
  - Resumes and portfolios: PDF or Word (DOCX), up to 10 MB, judged by `sniffFileKind` (no macros), stored in `recruiting-docs` under `pool/<applicantId>/<fileId>.<ext>`. Old Word (DOC) files are refused.
  - Videos: MP4 or WebM, up to 200 MB (`MAX_POOL_VIDEO_BYTES`), judged by the first 64 bytes, stored in the private bucket `applicant-videos` under `<applicantId>/<fileId>.<ext>`. The hosted project's file size cap must be at least 200 MB (see the production checklist).
  - At most 10 active files of each kind per person (checked again at finalize, under the person's lock). Archived people get no new files, and their files cannot be archived.
  - Viewing goes through `/api/talent-pool/files/[id]?mode=preview|download|play` (`pool.view`): a PDF in the page, a Word file rebuilt as safe plain HTML (`docxToPreviewBody`, `PREVIEW_HTML_CSP`), a 60-second download link, or a 300-second playback link. Every view writes `pool.file_view` (a video only at the start of a viewing). Never a storage link in the page, never cached.
  - Archiving a file hides it; the stored file stays. Audit rows (`pool.file_add`, `pool.file_archive`, `pool.file_view`) carry ids, kind, size and mode, never the file name.
  - The profile shows the warning "Never upload client records or anything with patient details."
  - Unfinished uploads count toward a limit of 20 per person per day (only the last 24 hours count, so old ones never lock anyone out).
  - A video's `sha256` covers only its first 64 bytes (a video is never read whole); never use it as a whole-file checksum, for example to spot duplicates.
  - **For the daily job (phase 6):** an upload token outlives its row (about 2 hours), so a rejected or cancelled upload can still put an object at its path. The job must also list the `pool/` prefix of `recruiting-docs` and the `applicant-videos` bucket and remove objects with no row, and remove again the paths of erased rows whose `storage_removed_at` is empty (an upload that was on its way when the person was erased).
  - Erase marks every file of the person `erased` and renames it "Removed file" in its transaction, then removes the stored objects after the commit and sets `storage_removed_at`. If storage fails, the erase still stands and the removal waits for the daily job (phase 6), which also clears pending uploads older than a day.
- **Interviews and system checks** (phase 3):
  - **Passed initial interview and system check (HR, 2026-12-04).** System checks are no longer scheduled. Active pool means the person passed the initial interview and the system check, so the mark IS the move to Active pool: the profile button "Passed initial interview and system check" (optional remark) calls `setApplicantStatus` with `active_pool`, and choosing Active pool by hand, in bulk or when adding someone does the same. Nothing new is stored: `passedChecks()` (constants) reads the first move into Active pool from the status history (or the day they were added, when they were added as Active pool), and leaving Active pool later (hired, a failed client interview) does not undo it. `eventSchema` refuses a NEW system check (`SCHEDULED_EVENT_KINDS` is initial and client interviews); one scheduled earlier can still be changed and given a result.
  - Kinds: initial interview, system check (older ones only), client interview. Every kind can be scheduled, confirmed, a no show, rescheduled or cancelled; interviews end in passed or failed; system checks in "System check passed", "Needs an upgrade" or "Uses a Mac". A database check keeps each result on its own kind.
  - HR types the date and time in their own zone (their clock setting, else Arizona); it is stored in UTC and shown in the viewer's zone with Manila alongside. A time more than a year away either way is refused, and so is a time the clock skips when daylight saving starts (`resolveTypedTime` in `time-input.ts`). Saving the edit form with the time unchanged keeps the stored instant exactly (in the hour that repeats in autumn, converting the text back could move it an hour).
  - The client is only for client interviews (database check); the interviewer must be a Super Admin, HR Admin or Recruiter with an active account.
  - Time, length, interviewer, client and place change only while the event is open (scheduled or confirmed). A finished one stays as it was: HR schedules a new one. A finished result can be corrected to another result (a wrong click), never reopened to scheduled or confirmed.
  - Every outcome change writes a `pool_event_history` row with who, when and the optional remark; the latest remark also sits on the event. The same outcome twice is refused. The remark shown on the event is the latest outcome's own (an outcome saved without one shows none; earlier remarks stay in the history). The person is locked before the event, so two changes never race.
  - Follow-ups (about the video resume, portfolio, system check, availability, documents or something else; by email, text, WhatsApp or call) are append-only. The day defaults to now; an earlier day (up to a year back) is stored at 12:00 UTC.
  - Archived people are read-only ("Restore them first."); the schedule leaves out archived and erased people. A day in the address that is not a real date falls back to today. The day list stops at 500 with a note.
  - Erase blanks every remark, place and note in the three tables; outcomes, kinds and times stay so counts still add up. Migration `0195` makes an erase one-way (`anonymized_at` never changes once set), since the redaction exceptions depend on it.
  - Audit rows (`pool.event_create`, `pool.event_update`, `pool.event_outcome`, `pool.follow_up`) carry ids, kinds, outcomes, times and "set"/"empty" for the place, remark and note, never their text.
  - The list's "Interview and SC" column says Passed when they are or ever were in Active pool (status now, or `active_pool` on either side of a status history row); "Follow-ups" is the count and the last day. Sorting by last follow-up puts people never followed up first. In a select list drizzle prints an outer column as a bare "id", so these subqueries name `"talent"."pool_applicants"."id"` in full.
- **Client links** (phase 4):
  - The secret is 32 random bytes (base64url, 43 characters); only its SHA-256 is stored. The full link is shown once, when it is made or replaced ("Make a new link" stops the old one at once). It is never logged, audited or kept.
  - Everyone on a link needs valid consent, must not be archived or erased, and must not be in a closed status (withdrew, hired, not qualified) (`shareProblem()`). This is checked when they are added (the whole request is refused, naming up to three people) and again on every view: someone whose consent runs out, who is archived or closed, or who is taken off disappears from the client's page at once. The HR page marks them "Hidden from the client".
  - A link works 14 days by default (1 to 90). Extending sets a new end from now (an expired link comes back); a turned-off link stays off and cannot be edited, extended or replaced, and an expired link must be extended before it is replaced. At most 50 people per link. "Files shown" on the HR page counts a picked file only while it is still active.
  - Files: each person's newest active resume and video are picked when they are added and shown only while still active. A file id from another link, person or kind is a 404.
  - The public side (`share-public.ts`, `/shared`, `/api/shared`) uses no account, no cookie and no browser storage (`share-privacy.test.ts` scans it), sends no referrer, and is never framed (the resume preview only by our own page), cached or indexed (`next.config.ts` headers). Order of checks: token shape, per-address limit (`sharePublic`, 300 per 10 minutes), hash lookup, not off or expired, then a per-link limit keyed by the hash, never the token (`sharePublicLink`, 600 per 10 minutes). The video redirect and every route answer are `no-store` (a hidden person stops playing at once), and the player loads nothing until play is pressed. An unknown, expired and turned-off link all show "This link is no longer available". Answers have their own limit per link (`shareRespond`, 60 per 10 minutes; the route says 429) and re-check under a lock that the link is still on and not expired. The notice goes to HR and to the link maker only while the maker's account is active. Both fail closed in production without Upstash, like the other public limits.
  - Answers are append-only and the latest per person counts, so the client can change their mind. The optional note (1,000 characters) and typed name are kept on the answer; no IP or browser is stored on it (the audit log records them for the visitor, as for ELEVATE Sign outside signers). The link's maker and HR get a notice with the kind of answer and a link, never the person's name or the note.
  - Audit: `pool.share_create`, `_update`, `_extend`, `_revoke`, `_rotate`, `_add`, `_remove` (ids, counts, "set"/"empty", never titles or messages); `pool.share_viewed`, `pool.share_file_viewed` (a video only at the start of a viewing) and `pool.share_responded` with no actor and ids only.
  - Erase takes the person off every link and blanks their answers' note and typed name (the kind of answer stays).
- **Email** is optional, stored lower-case, and unique among live people (not archived, not erased).
- **Recruiting is read, never written.**
  - "Add to applicant pool" reads the careers applicant through `candidateForPool()` in `recruiting/service.ts`.
  - It copies the name, email, phone and opening title with source "Careers page" and status Pending VR.
  - It copies a careers-form "keep my details" tick as consent (method `careers_form`), but only while that consent is still within 12 months and before the careers pool expiry.
  - If the person is already in the pool (same careers record or same email), their existing record opens instead, even when it is archived (HR restores it there). An advisory lock stops a double click from making two records.
  - Recruiting's old `in_pool` flag is untouched. Folding it in is a later clean-up.
- **Audit rows** carry ids, status values, consent method and date, and which fields are filled ("set" or "empty"). They never carry names, contact details or notes.
- **Pay** is a free-text "rate discussed" note only. Nothing computes pay.
- **Fake data only.** The real HR sheets never go in the repo, tests or a development database.

## The list page

- Folder rail, with a count per folder and a client if one is set.
- Filters in a GET form, so the address holds them: search (name, email, phone, positions), status, consent, source, video resume (has one or not), interview and system check (passed or not yet), BSN/RN, available, and archived.
- Sort by date added, updated, name, status or last follow-up (status sorts in HR's working order, the order of `POOL_STATUSES`). A link to an archived folder shows nobody. The page sizes come from `PagerLinks`.
- A table with a Video column, or cards with `?view=cards` ("Video ready" or "No video yet"; no thumbnail, since a preloaded video would request every file). Below tablet width the table stacks.
- A bulk bar for status, folder add or remove, "Share with a client (new link)" and "Add to a client link", at most 100 people at a time (50 on one link). Adding to a folder skips (and counts) anyone archived meanwhile; the people being added are locked `FOR SHARE` so an erase cannot slip in between.

## Tests

| What | Where |
|---|---|
| Unit | `src/modules/talent-pool/{constants,validators,filters,interviews,time-input,shares,share-privacy}.test.ts` |
| Every role and action | `tests/authz/talent-pool-actions.test.ts` and the rows in `tests/authz/matrix.test.ts` |
| Real Postgres | `tests/integration/talent-pool-schema.test.ts` (checks, unique email, triggers) `tests/integration/talent-pool.test.ts` (actions, list, profile, add from application) `tests/integration/talent-pool-files.test.ts` (uploads with `FakeStorage`, byte checks, limits, opening, erase) `tests/integration/talent-pool-interviews.test.ts` (times in a zone, outcomes and history, follow-ups, archived and erased people, the day schedule, list columns) and `tests/integration/talent-pool-shares.test.ts` (token hash, the guard, who the client sees, files per link, views, answers and notices, erase, the 50 cap) |
| E2E | `tests/e2e/talent-pool.spec.ts`: HR adds, records consent, sets a status, files in a folder, filters; HR uploads a resume and a video resume, previews and archives; HR schedules an initial interview, records the result and a follow-up, marks the person passed (Active pool) and finds it on the interviews page; HR shares someone by link, a signed-out client asks to interview them (no cookies), HR sees the answer and turns the link off; an Executive cannot add |
