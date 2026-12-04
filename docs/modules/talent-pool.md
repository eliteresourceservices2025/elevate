# Applicant pool (talent pool)

HR's pool of people to put forward to clients. It replaces the "ELITE Initial" and "ELITE Applicant Sheet" spreadsheets and the Google Drive folders HR used before. Design: `docs/superpowers/specs/2026-12-04-applicant-pool-design.md`. Build order: six phases, each with its own plan in `docs/superpowers/plans/`.

**Built (phase 1, 2026-12-04):** people, statuses with history, consent, folders, the list page (`/talent-pool`) and the profile (`/talent-pool/[id]`), archive and restore, erase for a privacy request, and "Add to applicant pool" from a careers application.

**Built (phase 2, 2026-12-04):** resumes, portfolios and video resumes on the profile (upload, preview in the page, download, play, archive), a Video column, a video filter and "Video ready" on the cards; erase removes the stored files.

**Still to come:** interview and system-check tracking with follow-ups (phase 3), client share links (phase 4), import from the old sheets (phase 5), and the daily job with the retention switch (phase 6).

## Where things live

- Module: `apps/elevate/src/modules/talent-pool/`
  - `constants.ts` holds the statuses, sources, consent methods, `consentState()` and the limits.
  - `schema.ts` defines five tables in the `talent` schema: `pool_applicants`, `pool_status_history`, `pool_folders`, `pool_folder_members` and `pool_files`.
  - `validators.ts`.
  - `service.ts` is server-only: the applicant lock, the in-transaction status change and the audit shape.
  - `actions.ts`.
  - `file-actions.ts` ("use server": request, finalize, cancel and archive a file) and `files.ts` (server-only: bucket and path, `openPoolFile`, erase helpers).
  - `filters.ts` parses the list address.
  - `queries.ts`.
  - `components/`.
- Migrations:
  - `0187_talent_pool.sql` creates the tables, checks and indexes.
  - `0188_talent_pool_guards.sql` adds triggers. `talent.pool_keep()` refuses deletes and id changes on applicants, folders and memberships. History is append-only through `talent.reject_change()`.
  - `0190_talent_pool_files.sql` and `0191_talent_pool_files_guards.sql`: the files table, and `talent.pool_files_keep()`, which allows a delete only of a pending row and never lets a file change its person, bucket, path or kind.
- Pages: `src/app/(app)/talent-pool/page.tsx` and `[id]/page.tsx`. Files are served by `src/app/api/talent-pool/files/[id]/route.ts`. The menu item is "Applicant pool" under Recruiting.

## Access

| Action | Who |
|---|---|
| `pool.view` | Super Admin, HR Admin, Recruiter, Executive (read-only) |
| `pool.manage` (add, edit, status, consent, folders, files, archive) | Super Admin, HR Admin, Recruiter |
| `pool.interview` (phase 3) | Super Admin, HR Admin, Recruiter |
| `pool.share` (phase 4) | Super Admin, HR Admin, Recruiter |
| `pool.import` (phase 5) | Super Admin, HR Admin |
| `pool.erase` | Super Admin, HR Admin |

"Add to applicant pool" on a careers application also needs `recruiting.view`.

## Rules

- **Consent before sharing.**
  - HR ticks that the person agreed, and picks how (phone, email, chat, in person, careers form) and the day. The day must be a real calendar day, no more than 1 day ahead, and the agreement must still last past today (`consentDateProblem()`, judged in whole UTC days so the time of day never changes the answer). The date picker stops at the viewer's own today, in their time zone. It is stored at 12:00 UTC so the day reads the same in Arizona and Manila.
  - Consent lasts `POOL_MONTHS` (12) months. Counsel is to confirm the length.
  - A database check keeps the consent columns all filled or all empty.
  - Nobody can be shared with a client without valid consent (enforced from phase 4). Imported people get no consent.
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
- Filters in a GET form, so the address holds them: search (name, email, phone, positions), status, consent, source, video resume (has one or not), BSN/RN, available, and archived.
- Sort by date added, updated, name or status (status sorts in HR's working order, the order of `POOL_STATUSES`). A link to an archived folder shows nobody. The page sizes come from `PagerLinks`.
- A table with a Video column, or cards with `?view=cards` ("Video ready" or "No video yet"; no thumbnail, since a preloaded video would request every file). Below tablet width the table stacks.
- A bulk bar for status and folder add or remove, at most 100 people at a time. Adding to a folder skips (and counts) anyone archived meanwhile; the people being added are locked `FOR SHARE` so an erase cannot slip in between.

## Tests

| What | Where |
|---|---|
| Unit | `src/modules/talent-pool/{constants,validators,filters}.test.ts` |
| Every role and action | `tests/authz/talent-pool-actions.test.ts` and the rows in `tests/authz/matrix.test.ts` |
| Real Postgres | `tests/integration/talent-pool-schema.test.ts` (checks, unique email, triggers) `tests/integration/talent-pool.test.ts` (actions, list, profile, add from application) and `tests/integration/talent-pool-files.test.ts` (uploads with `FakeStorage`, byte checks, limits, opening, erase) |
| E2E | `tests/e2e/talent-pool.spec.ts`: HR adds, records consent, sets a status, files in a folder, filters; HR uploads a resume and a video resume, previews and archives; an Executive cannot add |
