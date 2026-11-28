# Support Desk (phase S1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One Support desk that replaces Contact support and Tech issue reports: VAs file and follow tickets, handlers triage them with reply targets.

**Architecture:** The existing `src/modules/support` module grows ticket tables in the `ops` schema. Pure rules (routing, status, due times) live apart from the database service; actions stay thin. Old open items are copied by an idempotent script, then the old screens are removed.

**Tech Stack:** Next.js 16.3, Drizzle, Zod, Supabase Storage, Inngest, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-27-projects-and-support-design.md` (read its "Changes found while planning" section).

## Global Constraints

- Read `apps/elevate/AGENTS.md`, `CLAUDE.md` and `docs/modules/people-admin.md` first. Paths below are relative to `apps/elevate/`.
- Every action and query: `const user = await requireUser()` first, then `authorize()`. Every new action has a matrix row and per-role tests.
- Zod on the server for every input. `writeAudit()` in the same transaction as each change; audit rows and notifications carry ids and labels, never ticket text.
- Ticket text is encrypted with `fieldCrypto()`. Contexts: `support_ticket:<ticketId>:subject`, `support_ticket:<ticketId>:body`, `support_ticket_message:<ticketId>:<messageId>`.
- No ticket text by email, ever. `renderSupportEmail` is deleted.
- Categories: `hours | tracker_app | device | internet_power | sign_in | other`. Labels and hints: "My hours" / "Clock-in, breaks, missing hours"; "Time tracker app" / "ELEVATE Tracker or Jibble not working"; "Device" / "Laptop, headset"; "Internet or power" / "Outage"; "Sign-in" / "Account, MFA"; "Other" / "Anything else".
- Priorities `low | normal | high | urgent`. Default targets (calendar hours): urgent 1, high 4, normal 24, low 72.
- Statuses `new | open | waiting_on_requester | resolved | closed`.
- Times show in Arizona and Manila for every viewer, from server timestamps. Never hardcode a zone; use `src/lib/time.ts`.
- Screenshots: JPEG or PNG judged by bytes, 5 MB each, 3 at most, bucket `support-files`.
- Copy says "contractor/VA", plain sentence case, and every free-text form warns: never include client or patient information.
- RLS enabled on every new table, no public policies. Next migration is 0180.
- UI follows `src/ui-conventions.test.ts` (`PageHeader`, `PageContainer`, `TabNav`, `FormDialog`, `EmptyState`, status tokens). No `loading.tsx` on routes that call `notFound()`.
- Commit locally after tests and a review of the diff. Never push without the owner's OK.

## Decisions made while planning (owner may change)

- Starting priority: `high` for Internet or power and Sign-in, otherwise `normal`. Only handlers change it.
- Screenshot required for My hours, Time tracker app, Device, Internet or power (the existing tech-issue rule); optional for Sign-in and Other.
- "Day affected" required for My hours and Internet or power: not in the future, at most 31 days back.
- At most 10 unresolved tickets per person; filing keeps the `support` rate limit (5 per hour).
- A resolved ticket closes by itself after 7 days. A requester's reply reopens a resolved ticket; a closed one refuses replies.
- Opening a ticket as a handler is audited (`support.view`); decrypting subjects for the list is not audited row by row.

## Review Focus

1. A handler loses access (VA gets a new lead, agent flag removed, account archived): they see nothing, HR still sees the ticket, and it counts as Unassigned. Test in Task 4.
2. An internal note must never reach the requester through the thread, a count, a notification or a status change. Test in Task 4.
3. A requester with no people record (an HR-only account) files a My hours ticket: accepted, only HR is told, day judged in the default zone. Test in Task 3.
4. A screenshot id that is someone else's, already attached, or not really an image: the whole ticket is refused and nothing is half-saved. Test in Task 3.
5. The carry-over is run twice, or an old item was already answered: no duplicates, and answered items are not instantly overdue. Test in Task 8.

---

### Task 1: Pure rules and the two-zone time

**Files:**
- Create: `src/modules/support/rules.ts`, `src/modules/support/rules.test.ts`, `src/components/dual-zone-time.tsx`
- Modify: `src/lib/time.ts` (and its test)

**Interfaces — Produces:**
```ts
export const CATEGORIES = ["hours","tracker_app","device","internet_power","sign_in","other"] as const; export type Category;
export const CATEGORY_INFO: Record<Category, { label: string; hint: string }>;
export const PRIORITIES; export type Priority;  export const STATUSES; export type Status;
export type Route = "lead" | "desk";
export const DEFAULT_TARGET_HOURS: Record<Priority, number>;
export function routeFor(c: Category): Route;
export function defaultPriority(c: Category): Priority;
export function needsScreenshot(c: Category): boolean;
export function needsWorkDate(c: Category): boolean;
export function replyDueAt(createdAt: Date, p: Priority, targets: Record<Priority, number>): Date;
export function isOverdue(t: { status: Status; firstRepliedAt: Date | null; firstReplyDueAt: Date }, now: Date): boolean;
export function statusAfterRequesterReply(s: Status): Status | null; // null = refused
export function ticketRef(n: number): string; // "HD-1001"
// src/lib/time.ts
export function dualZoneLabel(date: Date | string): { full: string; compact: string };
```
`<DualZoneTime at={iso} variant="full" | "compact" />` renders a `<time dateTime={iso} title={full}>`.

- [ ] **Step 1: Write the failing tests**
```ts
expect(dualZoneLabel("2026-11-27T21:14:00Z").full).toBe("Fri Nov 27, 2:14 PM AZ · Sat Nov 28, 5:14 AM Manila");
expect(dualZoneLabel("2026-11-27T21:14:00Z").compact).toBe("Nov 27, 2:14 PM AZ / Nov 28, 5:14 AM MNL");
expect(CATEGORIES.filter((c) => routeFor(c) === "lead")).toEqual(["hours", "internet_power"]);
expect(CATEGORIES.filter(needsScreenshot)).toEqual(["hours", "tracker_app", "device", "internet_power"]);
expect(CATEGORIES.filter(needsWorkDate)).toEqual(["hours", "internet_power"]);
expect(defaultPriority("sign_in")).toBe("high"); expect(defaultPriority("device")).toBe("normal");
expect(replyDueAt(new Date("2026-11-27T00:00:00Z"), "urgent", DEFAULT_TARGET_HOURS).toISOString()).toBe("2026-11-27T01:00:00.000Z");
expect(isOverdue({ status: "waiting_on_requester", firstRepliedAt: null, firstReplyDueAt: new Date(0) }, new Date())).toBe(false);
expect(isOverdue({ status: "new", firstRepliedAt: null, firstReplyDueAt: new Date(0) }, new Date())).toBe(true);
expect(statusAfterRequesterReply("waiting_on_requester")).toBe("open");
expect(statusAfterRequesterReply("resolved")).toBe("open");
expect(statusAfterRequesterReply("closed")).toBeNull();
expect(ticketRef(1001)).toBe("HD-1001");
```
- [ ] **Step 2:** `pnpm test src/modules/support/rules.test.ts src/lib/time` — FAIL (not defined).
- [ ] **Step 3:** Implement. `dualZoneLabel` uses `formatDual` with `DEFAULT_TIMEZONE` and `SECONDARY_TIMEZONE`. `isOverdue` is true only for `new`/`open` with no first reply and a past due time.
- [ ] **Step 4:** Same command — PASS.
- [ ] **Step 5:** Commit `feat(support): ticket rules and two-zone times`.

### Task 2: Tables, support agent flag, permissions

**Files:**
- Modify: `src/modules/support/{schema,permissions}.ts`, `src/modules/core/schema.ts`, `src/modules/core/users.ts` (all three user builds), `src/lib/auth.ts`, `src/lib/authz.ts`, `src/lib/roles.ts`, `src/modules/documents/storage.ts`, `scripts/setup-storage.mts`, `tests/authz/matrix.test.ts`
- Create: `drizzle/0180_*.sql` (`pnpm db:generate`), `drizzle/0181_support_guards.sql`, `tests/integration/support-tickets.test.ts`

**Interfaces — Produces:**
- Tables in `ops`:
  - `support_tickets` (`supportTickets`): `id`, `number` (identity from 1001, unique), `requesterUserId`, `employeeId?`, `category`, `route`, `priority`, `status`, `subjectEnc`, `bodyEnc`, `workDate?`, `assigneeUserId?`, `correctionId?`, `firstReplyDueAt`, `firstRepliedAt?`, `overdueNotifiedAt?`, `resolvedAt?`, `closedAt?`, `legacyType?`, `legacyId?` (unique pair), `createdAt`, `updatedAt`.
  - `support_ticket_messages`: `id`, `ticketId`, `authorUserId`, `kind` (`reply|internal_note`), `bodyEnc`, `createdAt`. Append-only.
  - `support_ticket_events`: `id`, `ticketId`, `actorUserId?`, `kind` (`created|status|priority|category|assignee|correction`), `fromValue?`, `toValue?`, `createdAt`. Append-only.
  - `support_ticket_files`: `id`, `ticketId?`, `uploadedBy`, `bucket` (`support-files|employee-docs`), `storagePath` (unique), `mime`, `sizeBytes?`, `sha256?`, `createdAt`, `purgedAt?`.
  - `support_settings`: single row `id = 1`, four smallint target columns (1..720), `updatedBy`, `updatedAt`.
- Checks: allowed values; `resolved_at` set exactly when status is `resolved` or `closed`; `closed_at` exactly when `closed`.
- Triggers (0181, following `drizzle/0057_privacy_incidents.sql`): messages and events use `talent.reject_change()`; tickets refuse delete, truncate and changes to `number`, `requester_user_id`, `subject_enc`, `body_enc`, `created_at`.
- `core.users.is_support_agent boolean not null default false`; `AuthzUser.isSupportAgent?: boolean`; `PermissionRule.alsoFlag.support_agent?: Scope`.
- `BUCKETS.support = "support-files"` (JPEG/PNG, 5 MB).
- Permissions (keep `support.manage` until Task 8):

| Action | super_admin | hr_admin | team_lead | others | flag |
|---|---|---|---|---|---|
| `support.create` | own | own | own | own | |
| `support.handle` (lead-routed) | all | all | team | none | |
| `support.handle_desk` | all | all | none | none | `support_agent: all` |
| `support.manage_settings` | all | all | none | none | |
| `support.designate_agent` | all | none | none | none | |

- [ ] **Step 1:** Add the matrix rows (`"A A T - - -"`, `"A A - - - -"`, `"A A - - - -"`, `"A - - - - -"`) and a test that a user with `isSupportAgent` and role `employee` has `support.handle_desk` but not `support.handle`.
- [ ] **Step 2:** Write failing integration tests: updating or deleting a message or event raises; deleting a ticket raises; changing `body_enc` raises; `status='resolved'` without `resolved_at` violates the check.
- [ ] **Step 3:** `pnpm test tests/authz/matrix.test.ts` — FAIL.
- [ ] **Step 4:** Implement schema, flag plumbing and permissions; `pnpm db:generate`; hand-write 0181.
- [ ] **Step 5:** `pnpm db:migrate && pnpm storage:setup && pnpm test && pnpm test:integration tests/integration/support-tickets.test.ts && pnpm typecheck` — PASS.
- [ ] **Step 6:** Commit `feat(support): ticket tables, support agent flag, permissions`.

### Task 3: Filing a ticket with screenshots

**Files:**
- Create: `src/modules/support/ticket-actions.ts`, `src/modules/support/ticket-service.ts` (server-only)
- Modify: `src/modules/support/validators.ts`, `tests/authz/support-actions.test.ts`, `tests/integration/support-tickets.test.ts`

**Interfaces:**
- Consumes: Task 1 rules; `notify`, `hrUserIds`, `timeNoticeUserIds(tx, employeeId)`, `imageType(bytes)` (`attendance/service.ts`), `getDocumentStorage()`, `allowRequest("support" | "upload", userId)`.
- Produces:
```ts
requestTicketUpload(input: { mime; size }): Promise<ActionResult<{ id: string; path: string; token: string }>>
createTicket(input: { category; subject; details; workDate?: string; fileIds: string[] }): Promise<ActionResult<{ id: string; ref: string }>>
// ticket-service.ts
handlerAudience(tx, ticket: { route: Route; employeeId: string | null }): Promise<string[]>  // lead: timeNoticeUserIds + HR; desk: agents + HR; active accounts only
readTargets(executor): Promise<Record<Priority, number>>
```
- Limits: subject 3–120, details 10–2000; at most 6 unattached uploads per person; notification kind `support.new`, title "New support ticket", body = category label, link `/support-desk/<id>`.

- [ ] **Step 1: Failing tests** (integration unless noted):
  - "files a ticket encrypted, numbered, with due time": raw `subject_enc` does not contain the subject; `ref` matches `/^HD-\d{4,}$/`; due = created + 24 h for `device`.
  - lead route tells the lead and HR, desk route tells agents and HR, never the requester, and no notification contains subject or details.
  - refuses `hours` without a day or screenshot, a future day, a day 32 days back.
  - refuses another person's file id, a reused file id and a non-image file, and the ticket count is unchanged (Review Focus 4).
  - a requester without a people record can file `hours`; only HR is told (Review Focus 3).
  - refuses the 11th unresolved ticket.
  - Authz (mocked db): every role may call `createTicket` and `requestTicketUpload`.
- [ ] **Step 2:** `pnpm test:integration tests/integration/support-tickets.test.ts` — FAIL.
- [ ] **Step 3:** Implement. Verify files inside the transaction the way `verifyEvidence` does (read bytes, check type and size, store size and SHA-256); throw `ActionFailure` to roll back. `workDate` is compared with today in the requester's zone.
- [ ] **Step 4:** Same command plus `pnpm test tests/authz` — PASS.
- [ ] **Step 5:** Commit `feat(support): file a ticket`.

### Task 4: Thread, triage and queries

**Files:**
- Create: `src/modules/support/ticket-queries.ts`
- Modify: `ticket-actions.ts`, `ticket-service.ts`, `validators.ts`, `src/modules/attendance/queries.ts` (add `listCorrectionsForLink(employeeId)` returning id, day and status), tests

**Interfaces — Produces:**
```ts
standingOn(tx, actor, ticket): Promise<"requester" | "handler">   // throws ForbiddenError otherwise
replyToTicket({ ticketId, body, internal?: boolean })
updateTicket({ ticketId, status?: "open"|"waiting_on_requester"|"resolved", priority?, category?, assigneeUserId?: string | null })
resolveOwnTicket({ ticketId })
linkCorrection({ ticketId, correctionId: string | null })
openTicketFile({ fileId }): Promise<ActionResult<{ url: string }>>   // 60 s link, audited
getTicket(ticketId): Promise<TicketDetail>          // internal notes omitted for the requester
listMyTickets({ page }): Promise<Page<TicketRow>>
listDesk({ view: "mine"|"unassigned"|"open", category?, priority?, status?, page }): Promise<Page<TicketRow>>
countDesk(): Promise<{ waiting: number; overdue: number }>
listAssignable(ticketId): Promise<{ userId: string; name: string }[]>
```
Rules: nobody handles their own ticket (they act only as requester). A handler's first public reply sets `first_replied_at` and moves `new` to `open`; an internal note sets neither. Priority change before the first reply recomputes the due time from `created_at`. Category change recomputes `route`, clears the assignee and records both events. Assignee must be able to handle the ticket. Desk order: overdue first, then due time, then created.

- [ ] **Step 1: Failing tests:**
  - a lead sees and answers their report's `hours` ticket; another lead gets "You do not have access to do that."; an agent cannot open a lead-routed ticket; a lead cannot open a desk ticket.
  - an HR user cannot reply as handler, assign or resolve-as-handler on their own ticket.
  - internal note: absent from the requester's `getTicket`, no notification to the requester, `first_replied_at` still null, and the requester calling `replyToTicket({ internal: true })` is refused (Review Focus 2).
  - after the VA's manager changes, or the agent flag is removed, the old handler is refused and the ticket appears in HR's `unassigned` view (Review Focus 1).
  - requester reply: `waiting_on_requester` → `open`; `resolved` → `open` with `resolved_at` cleared; `closed` refused with "This ticket is closed. Open a new one."
  - priority to `urgent` before first reply sets due = created + 1 h.
  - `linkCorrection` refuses a correction of a different person.
  - authz per role for `updateTicket`, `listDesk`, `countDesk`.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implement. Lock the ticket row (`for("update")`) in every change. "Unassigned" means no assignee, or an assignee who can no longer handle it. Reply notifications: kind `support.reply`, link `/support/<id>` to the requester, `/support-desk/<id>` to the assignee (or `handlerAudience` when none). Replies use `allowRequest("reportMessage")`.
- [ ] **Step 4:** `pnpm test:integration tests/integration/support-tickets.test.ts && pnpm test tests/authz` — PASS (including `server-actions-guard`).
- [ ] **Step 5:** Commit `feat(support): replies, triage and queues`.

### Task 5: Overdue, auto-close and file clean-up jobs

**Files:**
- Create: `src/modules/support/jobs.ts`, `tests/integration/support-jobs.test.ts`
- Modify: `src/inngest/functions.ts`, `src/modules/health/registry.ts`, `docs/RUNBOOK.md`

**Interfaces — Produces:**
```ts
runSupportSweep(now = new Date()): Promise<{ overdue: number; closed: number }>
purgeSupportFiles(now = new Date()): Promise<{ purged: number }>
```
New function `support-sweep`, cron `*/30 * * * *`, registry `{ label: "Support tickets: overdue and auto-close", everyMinutes: 30 }` (about 1,440 runs a month). `purgeSupportFiles` runs inside the existing `evidence-purge` step: unattached uploads after 1 day, others 90 days after `closed_at`.

- [ ] **Step 1: Failing tests:** an overdue ticket is noticed once even across two runs (kind `support.overdue`, to the assignee, else the audience); answered or waiting tickets are not; resolved 7 days ago becomes closed with an event; a file is purged 91 days after close and kept at 89; a day-old unattached upload is deleted.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implement with `track()`; a priority change clears `overdue_notified_at` only when the new due time is in the future.
- [ ] **Step 4:** `pnpm test src/modules/health && pnpm test:integration tests/integration/support-jobs.test.ts` — PASS.
- [ ] **Step 5:** Commit `feat(support): overdue and clean-up jobs`.

### Task 6: The VA's Support pages

**Files:**
- Replace: `src/app/(app)/support/page.tsx`
- Create: `src/app/(app)/support/[ticketId]/page.tsx`, `src/modules/support/components/{new-ticket-form,ticket-thread,ticket-list}.tsx`, `tests/e2e/support-desk.spec.ts`
- Modify: `src/modules/attendance/components/evidence-field.tsx` (optional `note` prop replacing the retention sentence; current text stays the default)

**Interfaces — Consumes:** Task 3 and 4 actions and queries, `DualZoneTime`, `EvidenceField`, `MarkdownField` / `Markdown`, `PagerLinks`.

Behavior:
- `/support`: `PageHeader` title "Support", button "New ticket" (`FormDialog`) with six category tiles as a radio group (label and hint), subject, details, day affected (when `needsWorkDate`), screenshots, patient-data warning. `?category=<c>` and `?from=<path>` open it prefilled (`from` adds a line "I was on <path>" to the details). For My hours show the link "Need your hours fixed? Request a time correction" to `/attendance`. Below: the person's tickets (ref, subject, category, status chip, submitted in both zones).
- `/support/[ticketId]`: thread with both zones on every entry, status ("Waiting on you" for `waiting_on_requester`), reply box, "It's fixed now" button, screenshots. `orNotFound()`.
- Retention note: "Only you and the people handling this ticket can open it, and it is deleted 90 days after the ticket closes."

- [ ] **Step 1:** Write the first half of `tests/e2e/support-desk.spec.ts`: a VA files a My hours ticket with a PNG, sees an `HD-` ref and both "AZ" and "Manila" on the thread; submit stays disabled without the screenshot.
- [ ] **Step 2:** `pnpm test:e2e tests/e2e/support-desk.spec.ts` — FAIL.
- [ ] **Step 3:** Build the pages.
- [ ] **Step 4:** The e2e test, `pnpm test src/ui-conventions.test.ts`, `pnpm build` — PASS. Check both themes and phone width in the browser preview.
- [ ] **Step 5:** Commit `feat(support): ticket pages`.

### Task 7: Support desk, settings, navigation, dashboard

**Files:**
- Create: `src/app/(app)/support-desk/{page.tsx,[ticketId]/page.tsx}`, `src/app/(app)/settings/support/page.tsx`, `src/modules/support/components/{desk-table,triage-panel,settings-panels}.tsx`, `src/modules/support/settings-actions.ts`
- Modify: `src/lib/nav.ts`, `src/app/(app)/settings/page.tsx`, `src/components/shell/account-menu.tsx`, `src/modules/dashboard/{nav-work-counts,feed-queries}.ts`, tests

**Interfaces — Produces:**
```ts
setSupportTargets({ low, normal, high, urgent })      // support.manage_settings, integers 1..720
setSupportAgent({ email, enabled })                   // support.designate_agent; same shape as setPrivacyOfficer; refuses guests and archived accounts
```
Behavior:
- Nav: `/support` label "Support" (everyone). New `/support-desk` "Support desk", access `[{ action: "support.handle", scopes: ["team","all"] }, { action: "support.handle_desk", scopes: ["all"] }]`.
- Desk list: tabs Mine / Unassigned / All open (`TabNav` with `?view=`), filters, columns Ticket, Subject, Requester, Category, Priority, Submitted (compact two zones), Reply due ("Overdue 20m" in destructive, else "in 2h 10m"), `<Table stack>`, `PagerLinks`.
- Ticket page: thread with internal notes tinted and labelled "Internal note, the VA can't see this"; the reply box changes tint and button text ("Save internal note") in that mode; side panel for status, priority, category, handler, linked correction, and a link to `/attendance?tab=corrections`.
- `/settings/support`: targets (HR and Super Admin) and agents (Super Admin).
- Dashboard: an `AttentionItem` "N tickets waiting for you · M overdue" (counts only, `urgent` when overdue) in `feed-queries.ts`; nav badge `/support-desk` from `countDesk().waiting`.

- [ ] **Step 1: Failing tests:** authz per role for both settings actions; `setSupportAgent` audited and notified; nav hides `/support-desk` from a plain `employee` and shows it to a flagged agent; e2e second half: the lead opens the desk, adds an internal note, replies, the VA sees the reply and not the note, the lead resolves.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Build.
- [ ] **Step 4:** `pnpm test && pnpm test:e2e tests/e2e/support-desk.spec.ts && pnpm build` — PASS.
- [ ] **Step 5:** Commit `feat(support): support desk, settings, navigation`.

### Task 8: Carry over old items and retire the old inboxes

**Files:**
- Create: `src/modules/support/carry-over.ts`, `scripts/support-carry-over.mts` (package script `support:carry-over`, run with `--conditions react-server`), `tests/integration/support-carry-over.test.ts`
- Delete: `src/modules/support/{actions,queries,mail,service}.ts`, `src/modules/support/components/support-panels.tsx`, `src/modules/attendance/{issue-actions,issue-queries,issue-labels}.ts`, `src/modules/attendance/components/issue-panels.tsx`, `tests/e2e/{support,tech-issue}.spec.ts`, `tests/integration/{support,tech-issues}.test.ts`
- Modify: `src/app/(app)/attendance/page.tsx`, `src/modules/reports/{constants,service,actions}.ts`, `tests/integration/report-messages.test.ts` (use a correction), `src/modules/support/{constants,constants.test,validators}.ts`, `src/modules/dashboard/nav-work-counts.ts`, permissions and matrix (remove `support.manage`, `attendance.report_issue`, `attendance.handle_issue`), `tests/authz/{support,attendance}-actions.test.ts`, `src/app/(auth)/login/page.tsx`
- Keep: old tables in the schemas, unchanged and unwritten, and the `tech_issue_reports` branch of `purgeEvidence`.

**Interfaces — Produces:** `carryOverOldInboxes(opts: { apply: boolean; now?: Date }): Promise<{ support: number; techIssues: number; messages: number; files: number; skipped: number }>`

Mapping: support topics `sign_in` → sign_in, `time_clock` → hours, `jibble` → tracker_app, `data` and `other` → other. Tech kinds `clock` → hours, `jibble` → tracker_app, `device`, `internet_power`, `other`. Only `open` rows. Original `created_at` kept for ticket and messages. Tech subject = category label + " problem", body = `details`, `work_date` from `happened_at` in the person's zone. Thread rows are decrypted with `messageContext(reportId, messageId)` and re-encrypted. Screenshots become `support_ticket_files` with `bucket = 'employee-docs'`. A handler message present: `first_replied_at` = its time and status `open`; otherwise `new` with due = now + target. No notifications are sent.

- [ ] **Step 1: Failing tests:** a dry run writes nothing; an applied run maps every topic and kind, keeps created times, leaves threads readable and skips closed rows; a second run creates nothing; answered items are not overdue (Review Focus 5).
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implement (dry run by default, `--apply` writes, one transaction, audit `support.carry_over` with counts).
- [ ] **Step 4:** Retire old code. Attendance: remove the Technical issues tab and form, add a "Report a problem" link to `/support?category=hours`; `tab=issues` redirects to `/support` through the page's existing `MOVED` handling. Remove `support` and `tech_issue` from `REPORT_TYPES` and `TABLES` (database check unchanged). Login page: "Can't sign in? Email <supportAddress()>" as a mailto link. Wording "Contact support" → "Support" in menu and settings.
- [ ] **Step 5:** `pnpm lint && pnpm typecheck && pnpm test && pnpm test:integration && pnpm build` — PASS. `grep -rnE "reportTechIssue|submitSupportRequest|support\.manage\b" src tests` returns nothing.
- [ ] **Step 6:** Commit `feat(support): carry over and retire the old inboxes`.

### Task 9: Guides, notes and final check

**Files:**
- Create: `docs/modules/support-desk.md`, `content/help/attendance/work-the-support-desk.md`
- Modify: `content/help/getting-started/ask-for-help.md`, `content/help/settings/handle-support-requests.md`, `tests/help/{shots,demo-data}.ts`, `CLAUDE.md` (module-notes summary), `docs/DEPLOY.md`
- Delete: `content/help/my-time/report-a-clock-problem.md`, `content/help/attendance/handle-technical-issue-reports.md` (and links to them)

- [ ] **Step 1:** Write the guides with the real button names; update the shots; `pnpm help:shots` on a reset local database; re-read each guide against its pictures.
- [ ] **Step 2:** Write the module notes and the CLAUDE.md summary. DEPLOY.md release order: migrate, `pnpm storage:setup`, deploy, `pnpm support:carry-over` (dry run), then `--apply`, then pick support agents.
- [ ] **Step 3:** Full gate: `pnpm lint && pnpm typecheck && pnpm test && pnpm test:integration && pnpm build && pnpm test:e2e` — PASS.
- [ ] **Step 4:** Code review of the whole branch, fix findings, commit `docs(support): guides and notes`. Ask the owner before pushing.
