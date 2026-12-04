# Applicant pool, phase 2: resumes, portfolios and video resumes

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** HR stores each pool applicant's resume, portfolio and video resume in ELEVATE and views them in the page, replacing the per-applicant Google Drive folders.

**Architecture:**
- A new table, `talent.pool_files`.
- Files are uploaded in three steps, in the same pattern as announcement videos (`modules/announcements/content-files.ts`):
  1. The server checks the request and returns a one-time upload token.
  2. The browser uploads straight to private storage.
  3. The server checks the real file type by its bytes and activates the row.
- Documents go to the existing `recruiting-docs` bucket. Videos go to a new private bucket, `applicant-videos`.
- Files are served only through a signed-in route, with every view audited.

**Tech stack:** Next.js 16, Drizzle, Supabase Storage through `DocumentStorage`, Vitest with `FakeStorage`, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-04-applicant-pool-design.md` (Data model `talent.pool_files`; Files; Build order item 2).

## Global constraints

- Every exported "use server" function calls `requireUser()` first, then `authorize()`, then validates with Zod.
- `writeAudit()` runs in the same transaction as the change. Audit rows carry ids, kind and size only, never a file name.
- Never trust the browser's file name or type:
  - Documents are PDF or DOCX up to 10 MB (`MAX_FILE_BYTES`), judged by `sniffFileKind`.
  - Videos are MP4 or WebM up to **200 MB** (`MAX_POOL_VIDEO_BYTES`), judged by `sniffVideoKind` on the first bytes.
- Buckets are private. Download links last 60 seconds. Playback links last 300 seconds and are reused for one viewing.
- RLS is on for the new table, with no public policies.
- File rows are never hard-deleted once active. Archiving a file hides it. Only a pending (unfinished) upload row may be deleted.
- An erase (privacy request) removes the stored files for good.
- Upload screens carry the standard warning never to upload client or patient records.
- Fake data only.

## Review focus

1. **Wrong applicant.** A file id used with another applicant, or a pending or archived file, must never be served. Expect 404 and no audit leak.
2. **Archived or erased applicant.** Uploads are refused ("Restore them first."). An erased person's files are gone from storage and are never served again.
3. **Lying files.** A renamed .exe, a PDF declared as a video, a size over the cap, or a file missing in storage at finalize are each rejected, and the stored object is removed.
4. **Double finalize or finalize by someone else.** Only the uploader's own pending row finalizes, and only once.
5. **Executive.** They can view and play files but cannot upload or archive them. Team Lead and Employee get 404 on the route.

---

### Task 1: Table, guards, constants and validators

**Files:**
- Modify: `src/modules/talent-pool/schema.ts`, `constants.ts`, `validators.ts`, `src/modules/documents/storage.ts` (add `BUCKETS.poolVideos = "applicant-videos"`), `scripts/setup-storage.mts` (bucket: MP4 and WebM, 200 MB)
- Create: migrations `0190_talent_pool_files.sql` (generated) and `0191_talent_pool_files_guards.sql` (custom)
- Test: `src/modules/talent-pool/{constants,validators}.test.ts`, `tests/integration/talent-pool-schema.test.ts`

**Interfaces (produces):**
- `poolFiles`, with columns:
  - `id`, `applicantId`
  - `kind`: `resume`, `portfolio` or `video`
  - `bucket`, `path` (unique)
  - `fileName`: the cleaned display name, never trusted
  - `mimeType`, `sizeBytes`
  - `sha256`: `''` while pending
  - `state`: `pending`, `active`, `archived` or `erased`
  - `uploadedBy`, `createdAt`, `archivedAt`
  - `storageRemovedAt`: set once the object is gone after an erase
- `POOL_FILE_KINDS`, `POOL_FILE_KIND_LABELS` (Resume, Portfolio, Video resume), `MAX_POOL_VIDEO_BYTES = 200 * 1024 * 1024`, `MAX_ACTIVE_FILES_PER_KIND = 10`.
- `requestPoolFileSchema` takes `{ applicantId, kind, fileName (1..200), mimeType, sizeBytes (int > 0) }`. `poolFileIdSchema` takes `{ id }`.

- [ ] Write the tests.
  - Unit: the kinds and labels, the video cap value, and the schemas refusing an unknown kind or `sizeBytes: 0`.
  - Integration, guard trigger:
    - Deleting an active row fails.
    - Deleting a pending row works.
    - Changing `path`, `bucket` or `applicant_id` fails.
    - `kind` and `state` checks refuse unknown values.
- [ ] Run them. Expected: FAIL.
- [ ] Implement.
  - Trigger function `talent.pool_files_keep()`, `SET search_path = ''`:
    - DELETE only when `OLD.state = 'pending'`.
    - UPDATE never changes `id`, `applicant_id`, `bucket`, `path` or `kind`.
  - Add a TRUNCATE guard with `talent.reject_change()`.
  - Enable RLS.
  - Add the indexes `(applicant_id, kind) where state = 'active'` and `unique(path)`.
- [ ] Run them. Expected: PASS. Commit `feat(talent-pool): file table, guards and limits`.

### Task 2: Upload actions

**Files:**
- Create: `src/modules/talent-pool/files.ts` (server-only: storage helpers, `bucketForKind`, `discardPending`), `src/modules/talent-pool/file-actions.ts` ("use server")
- Test: `tests/authz/talent-pool-actions.test.ts` (four new cases), `tests/integration/talent-pool-files.test.ts` (uses `FakeStorage` via `setDocumentStorage`)

**Interfaces:**
- Consumes `lockLiveApplicant` and `RESTORE_FIRST` (service.ts) and `getDocumentStorage()`.
- Produces, all requiring `pool.manage`:

  | Action | Returns |
  |---|---|
  | `requestPoolFileUpload(input)` | `ActionResult<{ id; bucket; path; token; contentType }>` |
  | `finalizePoolFileUpload({ id })` | `ActionResult<{ id; kind; fileName; sizeBytes }>` |
  | `cancelPoolFileUpload({ id })` | `ActionResult` |
  | `archivePoolFile({ id })` | `ActionResult` |

- Paths:
  - Documents: `recruiting-docs` at `pool/<applicantId>/<uuid>.<ext>`.
  - Videos: `applicant-videos` at `<applicantId>/<uuid>.<ext>`.

- [ ] Write the tests. Every role per action in authz. Integration cases:
  - Request then finalize a PDF resume: the row is active with its sha256, and one `pool.file_add` audit row exists with no file name in it.
  - A DOCX portfolio works.
  - An MP4 video works, judged by its first 64 bytes.
  - EXE bytes declared as PDF are rejected with "That file is not a PDF or Word document (or it contains macros), so it was not saved."; the stored object is removed and the row deleted.
  - PDF bytes declared as a video are rejected.
  - A video over 200 MB at the request is refused with "A video can be up to 200 MB."
  - Finalize with nothing uploaded gives "We did not receive the file. Try uploading it again."
  - A second finalize gives "That upload was not found."
  - Another user's pending id gives "That upload was not found."
  - An archived applicant gives "Restore them first."
  - An 11th active resume gives "Archive an older resume first (10 at most)."
  - Archiving a file sets `state = 'archived'` and writes a `pool.file_archive` audit row.
- [ ] Run them. Expected: FAIL.
- [ ] Implement, mirroring `requestVideoUpload`, `finalizeVideoUpload`, `requestFileUpload` and `finalizeFileUpload`.
  - Pending rows belong to their uploader: finalize and cancel check `uploadedBy === actor.id`.
  - The file name is cleaned with `safeFileName` (exported from announcements/content-files).
- [ ] Run them. Expected: PASS. Commit `feat(talent-pool): resume, portfolio and video uploads`.

### Task 3: Viewing files, and erase removes them

**Files:**
- Modify: `src/modules/talent-pool/files.ts` (`openPoolFile`), `src/modules/talent-pool/queries.ts` (`getPoolApplicant` returns `files`), `src/modules/talent-pool/actions.ts` (`eraseApplicant`)
- Create: `src/app/api/talent-pool/files/[id]/route.ts`
- Test: `tests/integration/talent-pool-files.test.ts`

**Interfaces:**
- `openPoolFile(viewer, id, mode)` requires `pool.view`. `mode` is `"download"`, `"preview"` or `"play"`. It returns:
  - `{ kind: "download"; url }`
  - `{ kind: "pdf"; bytes }`
  - `{ kind: "docx"; bytes }`
  - `{ kind: "play"; url }`
  - `null` for a file that is not active, belongs to an erased person, or has a bad id.
- `getPoolApplicant(...).files` is `{ id, kind, fileName, sizeBytes, createdAt, uploadedByName }[]`, active files only, newest first.
- Route `GET /api/talent-pool/files/[id]?mode=preview|download|play`:
  - preview: a PDF inline, or a DOCX through `docxToPreviewBody` with `PREVIEW_HTML_CSP`
  - download: 307 to a 60-second link
  - play: 307 to a 300-second playback link
  - The route returns 404 for a forbidden or missing file.
  - It audits `pool.file_view` with `{ mode }`. Play is audited only when the range starts at 0.

- [ ] Write the tests (integration, with `FakeStorage`):
  - An active file opens in each mode.
  - Pending and archived files return null.
  - After an erase:
    - Every file row is `erased`.
    - `FakeStorage` no longer holds the objects.
    - `storageRemovedAt` is set.
    - `openPoolFile` returns null.
  - A storage failure during erase leaves `storageRemovedAt` null (to be retried by phase 6) but still commits the erase.
- [ ] Run them. Expected: FAIL.
- [ ] Implement.
  - The erase marks rows `erased` inside its transaction.
  - After the commit it removes the objects and sets `storageRemovedAt` on success.
- [ ] Run them. Expected: PASS. Commit `feat(talent-pool): view, play and erase applicant files`.

### Task 4: Profile and list UI

**Files:**
- Create: `src/modules/talent-pool/components/pool-files.tsx` (client: upload button per kind, list, archive, preview through `DocumentViewer`, `<video controls preload="metadata">`)
- Modify:
  - `src/app/(app)/talent-pool/[id]/page.tsx`: a "Files" section between Details and Status history.
  - `queries.ts` and the list page: a `hasVideo` and `hasResume` per row, a "Video" column, a `vr=yes|no` filter in "More filters", and cards showing "Video ready" or "No video yet".
  - `filters.ts`: `vr`.
  - `docs/PRODUCTION-CHECKLIST.md`: the hosted Supabase project file size cap must be at least 200 MB, and run `pnpm storage:setup`.
- Test: `src/modules/talent-pool/filters.test.ts` (`vr` parse and round trip), `tests/integration/talent-pool.test.ts` (the `vr` filter and the `hasVideo` flag)

- [ ] Write the tests. Run them. Expected: FAIL. Implement. Run them. Expected: PASS.
- [ ] Copy:
  - Buttons: "Upload resume", "Upload portfolio", "Upload video resume".
  - Section warning (an `Alert` with variant `warning`): "Never upload client records or anything with patient details."
  - Empty states: "No resume yet." and "No video resume yet."
  - A progress note while a video uploads: "Uploading… keep this page open."
- [ ] Commit `feat(talent-pool): files on the applicant profile and a video column`.

### Task 5: Docs, e2e and checks

**Files:**
- Modify: `docs/modules/talent-pool.md` (Files section and rules), root `CLAUDE.md` (one bullet under the Applicant pool entry)
- Modify: `tests/e2e/talent-pool.spec.ts` (new test). HR uploads a PDF resume (from `tests/helpers/resume-files` `makePdf`) and a tiny MP4 fixture. The resume preview frame loads, the video element has a `src`, and archiving the resume removes it from the list.

- [ ] Run `pnpm storage:setup` (local), then the e2e test. Expected: PASS.
- [ ] Run lint, typecheck, `pnpm test`, the talent-pool integration tests and `pnpm --filter elevate build`. Expected: all pass.
- [ ] Take screenshots of the profile's Files section, light and dark, at phone width.
- [ ] Run the whole-branch review on the most capable model. Then one fix pass with tests, and commit.
