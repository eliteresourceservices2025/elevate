# Applicant pool, phase 1 (pool core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** HR, Recruiters and Super Admins can add, edit, sort, filter, page and archive applicants in a new "Applicant pool". It includes the eight statuses with history, recorded consent, and folders. Executives get a read-only view. Phases 2 to 6 (files, interviews, client links, import, job) get their own plans.

**Architecture:** This is a new module `apps/elevate/src/modules/talent-pool/` in the `talent` schema. It follows the recruiting module's shape (`schema.ts`, `validators.ts`, `permissions.ts`, `constants.ts`, `queries.ts`, `actions.ts`, `service.ts`, `components/`). Pages live at `/talent-pool`. It never writes recruiting tables. It reads a careers applicant only through a new exported recruiting function.

**Tech stack:** Next.js 16 App Router, Drizzle, Zod, Vitest, Playwright. The UI components already exist (`PageHeader`, `PageContainer`, `TabNav`, `FormDialog`, `Table stack`, `PagerLinks`, `EmptyState`).

**Spec:** `docs/superpowers/specs/2026-12-04-applicant-pool-design.md`

## Global constraints

- All paths below are relative to `apps/elevate/` unless they start with `docs/`.
- **Statuses.** Stored values: `active_pool`, `pending_vr`, `pending_portfolio`, `pending_system_check`, `withdrew`, `failed_client_interview`, `hired`, `not_qualified`. Labels: "Active pool", "Pending VR", "Pending portfolio", "Pending system check", "Application withdrew", "Failed client interview", "Hired", "Not qualified".
- **Sources.** `jobstreet`, `facebook`, `referral`, `email`, `careers_page`, `talenthr`, `indeed`, `linkedin`, `other`.
- **Consent methods.** `phone`, `email`, `chat`, `in_person`, `careers_form`. Consent lasts `POOL_MONTHS` (12), counted from the consent date. Reuse `POOL_MONTHS` and `addMonthsUtc` from `modules/recruiting/constants.ts` by importing the constants (not the schema).
- **Every action:**
  - `const user = await requireUser()` comes first, outside `runAction`.
  - Then `await authorize(user, "pool.<x>")`, Zod `safeParse`, and `writeAudit()` in the same `tx`.
  - It returns `ActionResult`.
  - Audit rows carry ids, status values and field names only, never notes, emails or phone numbers.
- **Permissions** (matrix order is super_admin, hr_admin, team_lead, recruiter, executive, employee):

  | Action | Matrix row |
  |---|---|
  | `pool.view` | `A A - A A -` |
  | `pool.manage` | `A A - A - -` |
  | `pool.interview` | `A A - A - -` |
  | `pool.share` | `A A - A - -` |
  | `pool.import` | `A A - - - -` |
  | `pool.erase` | `A A - - - -` |

  Phase 1 registers all six so the matrix is complete. Only view, manage and erase get actions here.
- **Database and copy:**
  - Nothing is hard-deleted. Archive sets `archived_at`.
  - RLS is enabled on every new table, with no policies.
  - UI copy is sentence case and plain. Never say "PTO" or "employee" for applicants.
- **Tests:** fake data only, with Filipino-style invented names and `@example.com` emails. The real HR spreadsheets never go in the repo.

## Review focus

1. **A second record for the same person.** Adding someone whose email (any letter case) is already in the pool and not archived fails with "Someone with this email is already in the pool." This is enforced by the database index, and the action turns the error into that message.
2. **Sharing without consent.** Expired consent (`consent_expires_at <= now`) shows "Consent expired" in the list and counts as no consent. Phase 4 relies on `hasValidConsent()`.
3. **Search input.** Search text with `%`, `_` or a backslash is matched literally, not as a wildcard.
4. **Executive read-only access.** An Executive opening `/talent-pool` sees no Add, Edit, Archive, status or folder controls, and every write action refuses them.
5. **Folder names.** A duplicate folder name (case-insensitive, among active folders) fails. Archiving a folder leaves its applicants in place and only removes them from that folder's count.

---

### Task 1: Schema, migration and permissions

**Files:**
- Create: `src/modules/talent-pool/schema.ts`, `src/modules/talent-pool/constants.ts`, `src/modules/talent-pool/permissions.ts`
- Create: `drizzle/0187_talent_pool.sql` (from `pnpm db:generate`), `drizzle/0188_talent_pool_guards.sql` (hand-written)
- Modify: `src/lib/authz.ts` (register `talentPoolPermissions`), `tests/authz/matrix.test.ts` (six rows)
- Test: `tests/integration/talent-pool-schema.test.ts`, `src/modules/talent-pool/constants.test.ts`

**Interfaces:**
- **Produces, tables** (`talent` schema, `.enableRLS()`, column names as in the spec):
  - `poolApplicants`
  - `poolStatusHistory`
  - `poolFolders`
  - `poolFolderMembers`
- **Produces, constants:**
  - `POOL_STATUSES`, `type PoolStatus`, `POOL_STATUS_LABELS`
  - `POOL_SOURCES`, `POOL_SOURCE_LABELS`
  - `CONSENT_METHODS`, `CONSENT_METHOD_LABELS`
  - `MAX_FOLDERS = 200`
  - `hasValidConsent(row: { consentAt: Date | null; consentExpiresAt: Date | null }, now = new Date()): boolean`
- **Produces, permissions:** `talentPoolPermissions`.
- **Schema details:**
  - `pool_applicants`:
    - `email` is nullable, with a unique index on `lower(email)` where `archived_at is null and anonymized_at is null and email is not null`.
    - Check constraints on `status` and `source`.
    - Consent check: `(consent_at, consent_by, consent_method, consent_expires_at)` are all null or all set.
    - Indexes on `(status, created_at)` and `lower(full_name)`.
    - Text lengths are enforced in Zod, not the database.
  - `pool_folder_members` has a unique index on `(folder_id, applicant_id)` where `removed_at is null`.
  - `pool_folders` has a unique index on `lower(name)` where `archived_at is null`.
- **Guards migration (0188):**
  - `pool_status_history` is append-only, through `talent.reject_change()`, which already exists (0029).
  - The `pool_applicants` and `pool_folders` tables refuse DELETE, using a new `talent.pool_keep()` modelled on `ops.projects_keep()` in `drizzle/0183_projects_guards.sql`.

- [ ] **Step 1: Write the failing tests.**
  - `constants.test.ts`:
    - `hasValidConsent` returns false for nulls.
    - It returns false when `consentExpiresAt` equals now.
    - It returns true one millisecond before expiry.
    - `POOL_STATUSES` has exactly the 8 values above, and every status has a label.
  - Integration test:
    - A second active row with `"Ana@Example.com"` after `"ana@example.com"` throws a unique violation.
    - Archiving the first then inserting succeeds.
    - Setting `consent_at` without `consent_method` violates the check.
    - `DELETE FROM talent.pool_applicants` raises.
    - `UPDATE talent.pool_status_history` raises.
  - Matrix: add the six rows.
- [ ] **Step 2: Run the tests to confirm they fail.**
  - Run: `pnpm --filter elevate test src/modules/talent-pool tests/authz/matrix.test.ts`
  - Expected: FAIL (module missing, and the matrix reports unknown actions).
- [ ] **Step 3: Write the schema, constants and permissions; register them in `authz.ts`.** Then run `pnpm --filter elevate db:generate`, rename the output to `0187_talent_pool.sql`, and write `0188_talent_pool_guards.sql` by hand. Check the `drizzle/meta` journal entries.
- [ ] **Step 4: Run the tests to confirm they pass.**
  - Run: `pnpm --filter elevate test && pnpm --filter elevate test:integration tests/integration/talent-pool-schema.test.ts`
  - Expected: PASS.
- [ ] **Step 5: Commit** with `feat(talent-pool): schema, guards and permissions`.

### Task 2: Validators and write actions

**Files:**
- Create: `src/modules/talent-pool/validators.ts`, `src/modules/talent-pool/service.ts` (server-only helpers that take the acting user), `src/modules/talent-pool/actions.ts` (`"use server"`)
- Test: `src/modules/talent-pool/validators.test.ts`, `tests/authz/talent-pool-actions.test.ts`, `tests/integration/talent-pool.test.ts`

**Interfaces:**
- **Consumes:** Task 1 tables and constants.
- **Produces** (each returns `Promise<ActionResult<...>>`):

  | Action | Permission | What it does |
  |---|---|---|
  | `saveApplicant(input)` returning `{ id }` | `pool.manage` | Create or update (`id` optional). New rows start `pending_vr` unless a status is given. |
  | `setApplicantStatus({ applicantId, status, note? })` | `pool.manage` | Writes a `pool_status_history` row. Setting the same status fails with "It already has that status." |
  | `bulkSetStatus({ applicantIds (1..100), status })` | `pool.manage` | One transaction per applicant, plus one summary audit row. |
  | `recordConsent({ applicantId, method, at })` | `pool.manage` | `at` must not be in the future, nor more than 12 months back. `expires = addMonthsUtc(at, POOL_MONTHS)`. |
  | `withdrawConsent({ applicantId })` | `pool.manage` | Clears all four consent columns. |
  | `archiveApplicant({ applicantId })` and `restoreApplicant({ applicantId })` | `pool.manage` | |
  | `saveFolder({ id?, name, clientId? })` and `archiveFolder({ id })` | `pool.manage` | |
  | `setFolderMembers({ folderId, add: uuid[], remove: uuid[] })` | `pool.manage` | At most 100 each. |
  | `eraseApplicant({ applicantId, confirm: "ERASE" })` | `pool.erase` | Blanks name to "Removed applicant", plus email, phone, location, positions, notes, offer note and source detail. Sets `anonymized_at` and `archived_at`. Keeps the status history. |

- **Zod (`validators.ts`):**
  - Lengths: `fullName` 2..120, `email` optional (email format, at most 200, lower-cased), `phone` at most 40, `location` at most 120, `positions` at most 200, `sourceDetail` at most 120, `offerNote` at most 200, `notes` at most 4000.
  - Booleans: `bsnRn`, `discDone`. `available` is `true | false | null`.
  - `status` is in `POOL_STATUSES`; `source` is in `POOL_SOURCES` or null.
  - Folder `name` is 1..60 and plain: no `/` or `\`, trimmed.
  - A Postgres `23505` on the email index becomes "Someone with this email is already in the pool."

- [ ] **Step 1: Write the failing tests.**
  - Validators:
    - A bad email is refused.
    - `fullName` "A" is refused.
    - A folder name `"a/b"` is refused.
    - Email is lower-cased.
  - Authz (copy the shape of `tests/authz/recruiting-actions.test.ts`):
    - A `cases` array covering every action above, with `MANAGERS = ["super_admin","hr_admin","recruiter"]` and `HR = ["super_admin","hr_admin"]` for `eraseApplicant`.
    - Refused roles get `"You do not have access to do that."`.
  - Integration:
    - `saveApplicant` then `setApplicantStatus("active_pool")` writes one history row (from `pending_vr` to `active_pool`).
    - A duplicate email gives the friendly message.
    - `recordConsent` with `at` 13 months ago is refused.
    - `eraseApplicant` blanks the fields.
    - `archiveFolder` leaves membership rows untouched.
    - A duplicate folder name, any case, is refused.
- [ ] **Step 2: Run the tests to confirm they fail.**
  - Run: `pnpm --filter elevate test tests/authz/talent-pool-actions.test.ts src/modules/talent-pool`
  - Expected: FAIL.
- [ ] **Step 3: Implement `validators.ts`, `service.ts` and `actions.ts`.** Each action calls `revalidatePath("/talent-pool")`, and also `"/talent-pool/<id>"` where there is one.
- [ ] **Step 4: Run the unit, authz and integration tests, then `server-actions-guard.test.ts`.** Expected: PASS.
- [ ] **Step 5: Commit** with `feat(talent-pool): actions for applicants, status, consent and folders`.

### Task 3: Queries, the list page and navigation

**Files:**
- Create: `src/modules/talent-pool/filters.ts`, `src/modules/talent-pool/queries.ts`
- Create: `src/app/(app)/talent-pool/page.tsx`, `src/modules/talent-pool/components/folder-rail.tsx`, `applicant-table.tsx`, `applicant-cards.tsx`, `applicant-form-dialog.tsx`, `pool-bulk-bar.tsx`, `status-badge.tsx`
- Modify: `src/lib/nav.ts` (the "Applicant pool" item after "Applicants", with icon `FolderSearch`, `access: { action: "pool.view", scopes: ["all"] }`, and a description)
- Test: `src/modules/talent-pool/filters.test.ts`, the integration test for `listPoolApplicants`, and the existing `src/ui-conventions.test.ts` (it must still pass)

**Interfaces:**
- **Filters:**
  - `parsePoolFilters(sp: Record<string, string | string[] | undefined>): PoolFilters`.
  - `PoolFilters` has: `q`, `status`, `source`, `folder` (a uuid), `consent` (`"missing" | "valid" | undefined`), `bsnRn`, `available`, `archived` (boolean), `sort`, `dir`, `view` (`"table" | "cards"`).
  - `POOL_SORTS = ["name","status","added","updated"]`, defaulting to `added` `desc`.
  - `poolFiltersToQuery(f): Record<string, string | undefined>`.
- **Queries:**
  - `listPoolApplicants(filters, paging): Promise<{ rows: PoolRow[]; info: PageInfo; folders: FolderCount[]; canManage: boolean }>`. Requires `pool.view`.
  - `PoolRow` has: `id`, `fullName`, `email`, `phone`, `positions`, `status`, `source`, `consentState` (`"valid" | "expired" | "missing"`), `bsnRn`, `available`, `createdAt`, `folderIds`.
  - `FolderCount` is `{ id, name, clientName: string | null, count }`.
- **Search:** `ilike` on name, email and phone, with `%`, `_` and `\` escaped (review focus 3). Folder counts include active, non-archived applicants only.
- **Page:**
  - `PageContainer width="full"`, and a `PageHeader` titled "Applicant pool".
  - Actions are "Add applicant" (`FormDialog`, only when `canManage`). Phase 5 adds "Import" later.
  - Folder rail on the left (stacked above the list below the tablet width), with "All applicants", each folder, and "New folder" when `canManage`.
  - Filter form with `method="get"`.
  - `?view=cards` switches to cards. A card shows "No video yet" in phase 1.
  - The table uses `<Table stack>` and `<TableCell label=...>`, sortable header links, and `PagerLinks`.
  - The bulk bar (set status, add to folder) shows only when `canManage`.
  - `EmptyState` when there are no rows. The title is "Add your first applicant" when nothing is filtered, otherwise "No one matches these filters".

- [ ] **Step 1: Write the failing tests.**
  - `parsePoolFilters`:
    - `{ status: "bogus" }` gives `status: undefined`.
    - `{ sort: "name", dir: "asc" }` round-trips through `poolFiltersToQuery`.
  - Integration:
    - A search for `"50%"` does not match `"Ana"`.
    - The folder filter returns only members.
    - `consent=missing` excludes rows with valid consent.
    - Archived rows are hidden unless `archived=1`.
- [ ] **Step 2: Run the tests to confirm they fail.**
- [ ] **Step 3: Implement `filters.ts`, `queries.ts`, the page, the components and the nav entry.**
- [ ] **Step 4: Run `pnpm --filter elevate test`.** Expected: PASS, including `ui-conventions.test.ts` and any nav test.
- [ ] **Step 5: Commit** with `feat(talent-pool): applicant pool list with folders, filters, sort and paging`.

### Task 4: The profile page

**Files:**
- Create: `src/app/(app)/talent-pool/[id]/page.tsx`, `src/modules/talent-pool/components/profile-details.tsx`, `consent-card.tsx`, `status-control.tsx`, `status-history.tsx`, `folder-picker.tsx`
- Modify: `src/modules/talent-pool/queries.ts`
- Test: the integration test for `getPoolApplicant`

**Interfaces:**
- **Produces:** `getPoolApplicant(id): Promise<{ applicant: PoolApplicantDetail; history: StatusHistoryRow[]; folders: FolderCount[]; memberOf: string[]; canManage: boolean; canErase: boolean }>`. It requires `pool.view` and throws not-found for an unknown id. The page uses `orNotFound()`, with no `loading.tsx`.
- **Page:**
  - The breadcrumb goes back to the list address (the `withReturn` / `listAddress` pattern from `src/lib/return-to.ts`).
  - Header shows the status badge and the consent state.
  - Sections: Details (edit dialog), Consent (record or withdraw, with the HR wording "The applicant agreed to be kept in our pool and to have their profile shared with clients"), Folders, Status history.
  - "Erase personal data" sits behind `canErase` and a typed "ERASE" confirmation.
  - The Files, Interviews, Follow-ups and Shared-with tabs come in later phases. Do not add empty placeholders.

- [ ] **Step 1: Write the failing integration test.** It reads its own rows, history comes newest first, and an unknown id throws not-found.
- [ ] **Step 2: Run it to confirm it fails.**
- [ ] **Step 3: Implement the query, page and components.**
- [ ] **Step 4: Run it to confirm it passes,** plus `pnpm --filter elevate typecheck`.
- [ ] **Step 5: Commit** with `feat(talent-pool): applicant profile with consent, folders and history`.

### Task 5: Add to the pool from a recruiting application

**Files:**
- Modify: `src/modules/recruiting/queries.ts` (export `candidateForPool`), the application page panel in `src/modules/recruiting/components/application-panels.tsx` (button)
- Modify: `src/modules/talent-pool/actions.ts` (`addFromApplication`)
- Test: integration plus the authz case

**Interfaces:**
- **Produces:**
  - `candidateForPool(applicationId: string): Promise<{ candidateId: string; fullName: string; email: string; phone: string | null; position: string; poolConsentAt: Date | null } | null>`. It is a read only and lives in recruiting. It returns null for anonymized candidates.
  - `addFromApplication({ applicationId }): ActionResult<{ id }>`. It requires `pool.manage` and `recruiting.view`.
- **Behaviour of `addFromApplication`:**
  - It creates a pool applicant with `source: "careers_page"`, `candidate_id` set, and `positions` taken from the opening title.
  - If the candidate ticked "keep my details", consent is recorded with method `careers_form` at their `poolConsentAt`.
  - If the email already exists, it returns the existing id with no error, and the button reads "Open in applicant pool".

- [ ] **Step 1: Write the failing tests.**
  - The authz case lists only `MANAGERS`.
  - Integration:
    - Adding copies the fields.
    - Adding twice returns the same id.
    - An anonymized candidate gives "Their personal data was removed."
- [ ] **Step 2: Run them to confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to confirm they pass.**
- [ ] **Step 5: Commit** with `feat(talent-pool): add a careers applicant to the applicant pool`.

### Task 6: Docs, e2e and build check

**Files:**
- Create: `docs/modules/talent-pool.md` (rules: consent before sharing, append-only history, no hard delete, never write recruiting tables, fake data only), `tests/e2e/talent-pool.spec.ts`
- Modify: root `CLAUDE.md` (a "Talent pool" entry under Module notes, three bullets)

- [ ] **Step 1: Write the Playwright test.**
  - HR signs in, opens "Applicant pool", adds "Maria Santos" (`maria.santos.e2e@example.com`), records consent by phone, and sets the status to Active pool.
  - HR creates the folder "Medical VA", adds her, and filters by the folder: one row.
  - An Executive opens the page and sees no "Add applicant" button.
- [ ] **Step 2: Run** `pnpm --filter elevate test:e2e tests/e2e/talent-pool.spec.ts` with the local Supabase running and migrated. Expected: PASS.
- [ ] **Step 3: Run the full check:** `pnpm lint && pnpm typecheck && pnpm test && pnpm --filter elevate test:integration && pnpm --filter elevate build`. Expected: all pass.
- [ ] **Step 4: Check the built app in the browser pane.**
  - Pages: `/talent-pool` (table and cards), a profile, and the phone-width layout.
  - Both light and dark themes.
  - The console is free of errors.
  - Take screenshots.
- [ ] **Step 5: Code review of the branch** (`superpowers:requesting-code-review`), fix what it finds, then commit with `docs(talent-pool): module notes and e2e`. Ask the owner before pushing.
