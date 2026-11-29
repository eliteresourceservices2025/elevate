# Projects calendar and board templates (phase P2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Status: the build steps, the screens and the built-in templates were approved by the owner on 2026-11-28. Built on 2026-11-28; not pushed.**

**Goal:** A Calendar view on every board, and board templates that start a new board with columns, labels and dated tasks.

**Architecture:** Everything stays in `src/modules/projects`. Pure rules (month grid, template shape, due offsets, built-in templates) live apart from the database. The calendar changes a date through the existing `updateCard` action, so it adds no new write path. Custom templates are one new table, `ops.board_templates`; the four built-in templates are code.

**Tech Stack:** Next.js 16.3, Drizzle, Zod, `date-fns`, `@dnd-kit/core`, Vitest, Playwright. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-27-projects-and-support-design.md` (sections "Phase P2" and "Changes found while building Projects core").

## Global Constraints

- Read `apps/elevate/AGENTS.md`, `CLAUDE.md` and `docs/modules/projects.md` first. Paths below are relative to `apps/elevate/`.
- Start from `main` if pull request 205 has merged, otherwise from `claude/compassionate-turing-8b18ee`.
- Every action and query: `const user = await requireUser()` first, then `authorize()`, then the board gate where a board is read or written. Every new action has a matrix row and per-role tests. Never pass `allowGuest`.
- Zod on the server for every input. `writeAudit()` in the same transaction as each change. Audit rows carry ids and counts only: no board name, card title, template name or checklist text.
- Template contents are encrypted with `fieldCrypto()`, context `board_template:<templateId>`. Template names, descriptions and date labels are plain text.
- Nothing is deleted: templates are archived (database trigger).
- RLS on every new table, no public policies. Generate migrations; do not assume a number (recheck other branches).
- No new job, no Supabase Realtime. The calendar uses the same 20-second board check as the board view.
- Dates are plain days (`yyyy-mm-dd`); never turn one into an instant. "Today" is `todayFor(db, user.id)`.
- Weeks start on Sunday. Due offsets are calendar days.
- Every free-text form warns: never include client or patient information.
- Copy says "contractor/VA", never "employee", in anything a VA can read.
- UI follows `src/ui-conventions.test.ts`. No `loading.tsx` on routes that call `notFound()`.
- Template limits: name 3-80, description 300, date label 1-40, 12 columns, 20 labels, 50 starter tasks, 50 checklist items per task, offsets from -730 to 730, 50 custom templates not archived.
- Commit locally after tests and a read of the diff. Never push without the owner's OK.

## Decisions made while planning (approved with the build steps)

1. **Built-in templates are fixed.** They are code, so they cannot be edited or archived in ELEVATE. To change one, make a board from it, change the board, and save it as a new template.
2. **HR and Super Admin make a template from a board** ("Save as template" in Board settings), not in a separate editor. They must be on that board. On the templates page they can rename, describe, archive and restore. To change what a template holds, save it again and archive the old one.
3. **A template keeps:** columns, labels, and tasks (title, column, labels, priority, checklist text, due date as days from a key date). **It never keeps:** descriptions, comments, files, assignees, watchers, history, archived tasks, removed checklist items, or any task made from a support ticket.
4. **Everyone who can make a board can see a template's titles and checklists**, even if the board it came from was private to its members. The save screen lists them and says so before saving.
5. A task saved from a "done" column starts in the first column that is not done.
6. **Dates are set from one key date** chosen when the board is made (for example "Last working day"). A task is due that many calendar days before or after it. Weekends are not skipped. The key date can be in the past.
7. A new board does not remember which template made it. The audit row records it. (The spec's `boards.template_id` is not added.)
8. Templates assign nobody and send no notifications.
9. Dragging on the calendar changes only the due date. The start date is left as it is (the timeline in P3 will need a rule).
10. On a phone the calendar is a list of days that have tasks, not a grid.
11. Tasks without a due date sit under the calendar and can be dragged onto a day. Removing a date is done with "Change date".

## Approved screens (no further design gate)

Mock-ups: https://claude.ai/artifact/1xUne3ckLfVCQWX1NwwcZ5. Where a task says "after the design gate", that is satisfied.

- **Calendar tab** on a board: `Board | List | Calendar`. Month name, previous, next and "Today". A Sunday-first grid. Each day shows up to 3 tasks and "+N more". Finished tasks are struck through, overdue ones are marked. A task opens the same side panel. Each task has a "Change date" button (date field, "Remove date") for keyboard and screen-reader use. "No due date" list below.
- **New board:** "Start from" (Blank board or a template). Choosing a template shows its columns and tasks, and a key date field.
- **Board settings:** "Save as template" section (HR and Super Admin only).
- **Settings > Board templates:** built-in templates (read only) and your templates (edit, archive, restore).

## Built-in templates (approved)

Numbers are days from the key date.

**New client onboarding wave** (key: "builtin:client_onboarding"; date label "First day of the new team"; columns To do, In progress, Waiting on client, Done; labels Client = info, Hiring = success, Access = warning, Training = neutral)

| Days | Label | Task | Checklist |
|---|---|---|---|
| -21 | Client | Confirm roles, headcount and shift hours with the client | Roles and headcount; Shift hours and time zone; Start date |
| -14 | Hiring | Shortlist and confirm contractors/VAs | |
| -10 | Hiring | Send offers and collect signatures | |
| -7 | Access | Add the client and its projects in ELEVATE | |
| -5 | Access | Set schedules and attendance leads | |
| -5 | Access | Prepare devices and sign-ins | Equipment assigned; Accounts requested; Two-step sign-in set up |
| -3 | Training | Confirm required training is passed | HIPAA; Cybersecurity basics; Client add-on, if there is one |
| 0 | Training | First-day welcome and walkthrough | |
| 7 | Client | First-week check-in with the client | |

**Policy rollout** (key: "builtin:policy_rollout"; date label "Day the policy takes effect"; columns To do, In review, Ready to publish, Done; labels Writing = info, Approval = warning, Communication = success)

| Days | Label | Task | Checklist |
|---|---|---|---|
| -30 | Writing | Draft the policy | |
| -21 | Approval | Review with counsel | |
| -14 | Approval | Get executive approval | |
| -7 | Communication | Publish the policy in ELEVATE | Publish as a new version; Ask for acknowledgment; Check who it is for |
| -7 | Communication | Announce it to the team | |
| 7 | Communication | Follow up missing acknowledgments | |
| 30 | Writing | Review how the policy is working | |

**Hiring drive** (key: "builtin:hiring_drive"; date label "Target start date"; columns To do, In progress, Done; labels Sourcing = info, Screening = neutral, Interviews = warning, Offer = success)

| Days | Label | Task | Checklist |
|---|---|---|---|
| -45 | Sourcing | Confirm openings and requirements | |
| -40 | Sourcing | Post the job in Recruiting | Job post written; Application form checked |
| -38 | Sourcing | Share the job post | |
| -28 | Screening | Screen applications | |
| -18 | Interviews | Interview the shortlist | Interviewers chosen; Scorecards ready |
| -10 | Offer | Send offers | |
| -3 | Offer | Mark as hired and start onboarding in ELEVATE | |

**Offboarding** (key: "builtin:offboarding"; date label "Last working day"; columns To do, In progress, Done; labels Handover = info, Access = destructive, Equipment = warning, Records = neutral)

| Days | Label | Task | Checklist |
|---|---|---|---|
| -14 | Records | Confirm the last working day and tell the lead | |
| -14 | Records | Start offboarding in ELEVATE | |
| -10 | Handover | Plan the work handover | Open tasks listed; New owner for each; Notes shared |
| -7 | Handover | Move direct reports to another lead | |
| -2 | Records | Hold the exit interview | |
| 0 | Access | Remove client and system access | Ask the client to remove their access; Sign out of shared tools; Remove from group chats |
| 0 | Equipment | Collect equipment | |
| 3 | Records | Check final hours are approved | |

All built-in tasks have priority `normal`. The Offboarding board is for planning; access removal and equipment are still done in ELEVATE Offboarding.

## Review Focus

1. A template made from a board that holds a ticket task, descriptions, comments, assignees, archived tasks or removed checklist items: none of them appears in the stored template or its preview. Test in Task 6.
2. Key date and offsets across a month end, a year end and 29 February: the due date is the exact calendar day, for a viewer in any time zone. Test in Task 1.
3. A task dropped on the day it is already on does nothing; a drag that finishes after the board was archived (or by someone who lost edit access) is refused with a message and the task goes back. Test in Task 3.
4. A day with 15 tasks: the grid stays readable and every task can be reached and moved with the keyboard. Test in Task 3.
5. A stored template that cannot be read (wrong shape or version) is left out of the New board list instead of breaking it. Test in Task 6.

---

### Task 1: Pure rules for the calendar and templates

**Files:** Create `src/modules/projects/{calendar.ts,calendar.test.ts,templates.ts,templates.test.ts,builtin-templates.ts}`. Modify `rules.ts` (limits).

**Interfaces — Produces:**
```ts
// calendar.ts (no server imports)
export function parseMonth(value: unknown, today: string): string;      // "yyyy-MM"; anything else, or a year outside 2000-2100, gives today's month
export function shiftMonth(month: string, by: number): string;
export function monthGrid(month: string): string[][];                  // weeks of 7 "yyyy-MM-dd", Sunday first, covering the month
// templates.ts (no server imports)
export const templateContentSchema: z.ZodType<TemplateContent>;
export type TemplateContent = {
  version: 1;
  columns: { name: string; isDone: boolean }[];
  labels: { name: string; tone: LabelTone }[];
  cards: { title: string; column: number; labels: number[]; priority: Priority; dueOffsetDays: number | null; checklist: string[] }[];
};
export function dueFromOffset(keyDate: string, offset: number | null): string | null;
export function offsetFromDue(keyDate: string, dueDate: string | null): number | null;
export type BoardSnapshot = {
  columns: { id: string; name: string; isDone: boolean }[];             // live, in order
  labels: { id: string; name: string; tone: LabelTone }[];             // live
  cards: { columnId: string; title: string; priority: Priority; dueDate: string | null; labelIds: string[]; checklist: string[]; fromTicket: boolean }[];  // live, in board order
};
export function contentFromBoard(snapshot: BoardSnapshot, keyDate: string): { ok: true; content: TemplateContent; skippedTicketTasks: number } | { ok: false; error: string };
// builtin-templates.ts
export const BUILTIN_KEYS = ["builtin:client_onboarding", "builtin:policy_rollout", "builtin:hiring_drive", "builtin:offboarding"] as const;
export const BUILTIN_TEMPLATES: readonly { id: (typeof BUILTIN_KEYS)[number]; name: string; description: string; dateLabel: string; content: TemplateContent }[];
```
Built-in names and descriptions: "New client onboarding wave" / "Getting a new client's team ready to start."; "Policy rollout" / "Writing, approving and publishing a policy."; "Hiring drive" / "Filling a set of openings by a start date."; "Offboarding" / "Planning someone's last two weeks." Contents are the tables above.

Errors from `contentFromBoard`: "A template holds 50 starter tasks at most. Archive some tasks first."; "A template needs a column that does not count as done."; "A due date is more than two years from the key date."

- [ ] **Step 1: Write the failing tests**
```ts
expect(monthGrid("2026-02")).toHaveLength(4);                           // 1 Feb 2026 is a Sunday
expect(monthGrid("2026-12")[0]![0]).toBe("2026-11-29");
expect(monthGrid("2026-12").at(-1)!.at(-1)).toBe("2027-01-02");
expect(shiftMonth("2026-12", 1)).toBe("2027-01");
for (const bad of ["2026-13", "26-1", "", undefined, "1999-12", ["2026-01"]]) expect(parseMonth(bad, "2026-11-28")).toBe("2026-11");
expect(dueFromOffset("2028-03-01", -1)).toBe("2028-02-29");
expect(dueFromOffset("2027-01-01", -1)).toBe("2026-12-31");
expect(dueFromOffset("2026-11-28", 0)).toBe("2026-11-28");
expect(dueFromOffset("2026-11-28", null)).toBeNull();
expect(offsetFromDue("2028-03-01", "2028-02-29")).toBe(-1);
for (const t of BUILTIN_TEMPLATES) expect(templateContentSchema.safeParse(t.content).success).toBe(true);
expect(BUILTIN_TEMPLATES.map((t) => t.content.cards.length)).toEqual([9, 7, 7, 8]);
```
Also: the schema refuses a card pointing at a missing column or label, a card in a done column, an extra key, 51 cards, and offset 731; `contentFromBoard` moves a card from a done column to the first open column, drops cards with `fromTicket` and counts them, drops unused nothing (all live labels and columns stay), and returns each error above.

- [ ] **Step 2:** `pnpm exec vitest run src/modules/projects` — FAIL (modules missing).
- [ ] **Step 3:** Implement with `date-fns` on `parseISO` dates; `strictObject` for the schema.
- [ ] **Step 4:** Same command — PASS.
- [ ] **Step 5:** Commit `feat(projects): calendar and template rules`.

### Task 2: Calendar data

**Files:** Modify `src/modules/projects/{card-queries.ts,validators.ts}`. Create `tests/integration/projects-calendar.test.ts`. Modify `tests/authz/projects-cards-actions.test.ts`.

**Interfaces — Consumes:** `monthGrid`, `parseMonth`, `boardAccess`, `todayFor`.
**Produces:**
```ts
export type CalendarCard = { id: string; title: string; priority: Priority; dueDate: string | null; done: boolean; assignees: Person[]; ticketRef: string | null };
export type CalendarView = { month: string; today: string; dated: CalendarCard[]; undated: CalendarCard[] };
getCalendar({ boardId, month }: { boardId: string; month: unknown }): Promise<CalendarView>
```
`dated` holds live cards due inside the grid (first to last visible day), in due date then board order. `undated` holds live cards with no due date that are not done.

- [ ] **Step 1:** Failing tests: a card due on a leading day of the grid is included and one a day outside is not; archived cards are left out; a done card with a date is shown with `done: true`; a done card without a date is not in `undated`; a viewer may read; a non-member, a removed member and a VA assignee get ForbiddenError; per-role authz.
- [ ] **Step 2:** `pnpm test:integration tests/integration/projects-calendar.test.ts` — FAIL.
- [ ] **Step 3:** Implement. Select only what `CalendarCard` needs (no checklist, comment or file counts).
- [ ] **Step 4:** Same command plus `pnpm exec vitest run tests/authz` — PASS.
- [ ] **Step 5:** Commit `feat(projects): calendar data`.

### Task 3: Calendar screen (after the design gate)

**Files:** Create `src/modules/projects/components/{calendar-view,calendar-task,change-date}.tsx`. Modify `src/app/(app)/projects/[boardId]/page.tsx`, `tests/e2e/projects.spec.ts`.

**Interfaces — Consumes:** `getCalendar`, `shiftMonth`, `monthGrid`, `updateCard({ cardId, dueDate })`, `useRun`, `usePaged` for the undated list.

Address: `/projects/<boardId>?view=calendar&month=yyyy-MM`, plus `&card=<id>` for the side panel; closing the panel returns to the same month.

- [ ] **Step 1:** Extend the browser test:
  - the Calendar tab shows the month with a task on its due date;
  - dragging it to another day keeps it there after a reload;
  - dropping it on its own day sends no request;
  - "Change date" with only the keyboard moves it, and "Remove date" puts it under "No due date";
  - with 15 tasks on one day, 3 show, "+12 more" reveals the rest, and the last one's "Change date" is reachable by keyboard;
  - archive the board in a second tab, then drag: a message appears and the task is back on its old day;
  - a viewer sees tasks with no drag handle and no "Change date";
  - at phone width there is a list of days and no grid;
  - "Next month" changes the address and the month heading.
- [ ] **Step 2:** `pnpm exec playwright test tests/e2e/projects.spec.ts --project=chromium` — FAIL.
- [ ] **Step 3:** Build it. Each day cell is a `useDroppable` with id = the date; the "No due date" list is not a drop target. The task moves on screen at once and the server's answer wins (as `board-view.tsx`). Drag handle only with the pointer and touch sensors; the keyboard path is "Change date". The grid is a table with a caption naming the month, and each day's heading is its full date for screen readers. Overdue uses the `destructive` token plus the word "Overdue".
- [ ] **Step 4:** Same command — PASS; `pnpm exec vitest run src/ui-conventions.test.ts` — PASS. Check light, dark and phone width in the browser.
- [ ] **Step 5:** Commit `feat(projects): calendar view`.

### Task 4: Templates table and permission

**Files:** Modify `src/modules/projects/{schema.ts,permissions.ts}`, `tests/authz/matrix.test.ts`. Create `drizzle/<next>_board_templates.sql`, `<next>_board_templates_guards.sql`, `tests/integration/projects-templates-tables.test.ts`.

**Interfaces — Produces:** `ops.board_templates(id, name, description, date_label, content_enc, created_by, created_at, updated_at, archived_at)`; permission `projects.manage_templates` (super_admin, hr_admin, `all`); matrix row `"A A - - - -"`.

- [ ] **Step 1:** Failing tests: a template cannot be deleted or truncated; `content_enc`, `created_by` and `created_at` cannot be changed; two templates not archived cannot share a name whatever the capitals; an archived name can be used again; the name and date label length checks hold; matrix row.
- [ ] **Step 2:** `pnpm test:integration tests/integration/projects-templates-tables.test.ts` and `pnpm exec vitest run tests/authz/matrix.test.ts` — FAIL.
- [ ] **Step 3:** Add the schema with `.enableRLS()`, `pnpm db:generate`, hand-write the guard migration (pattern: `drizzle/0183_projects_guards.sql`).
- [ ] **Step 4:** Both — PASS.
- [ ] **Step 5:** Commit `feat(projects): board templates table`.

### Task 5: Make a board from a template

**Files:** Modify `src/modules/projects/{board-actions.ts,validators.ts,service.ts}`. Create `tests/integration/projects-from-template.test.ts`. Modify `tests/authz/projects-actions.test.ts`.

**Interfaces — Consumes:** Task 1 `dueFromOffset`, `BUILTIN_TEMPLATES`, `templateContentSchema`.
**Produces:**
```ts
// validators.ts: createBoardSchema gains template?: { id: <uuid | BUILTIN_KEYS>, keyDate: "yyyy-MM-dd" }. updateBoardSchema must not gain it.
// service.ts
export const templateContext = (templateId: string) => `board_template:${templateId}`;
export async function templateContent(executor: Executor, id: string): Promise<TemplateContent>;  // ActionFailure "That template is not available." when missing, archived or unreadable
export async function fillBoard(tx: Tx, actor: { id: string }, boardId: string, content: TemplateContent, keyDate: string): Promise<void>;
createBoard({ name, description, template? }) -> { id }
```
`fillBoard` inserts in bulk: columns and labels, then cards with `evenRanks` per column, `card_labels`, checklist items (encrypted, `card_item:<itemId>`), one `created` row in `card_events` per card and the creator as watcher. No notifications. With a template, the three default columns are not added. The one `board_create` audit row gets metadata `{ templateId, tasks }`.

- [ ] **Step 1:** Failing tests: each built-in makes its columns, labels and tasks in order with the expected due dates for key date `2028-03-01`; checklist text is encrypted at rest; no task is done or assigned; no notification is sent; an archived or unknown template id makes no board at all; a custom template works; an employee-only account is refused; blank creation is unchanged; the audit row holds no names or titles; `updateBoard` ignores a `template` key.
- [ ] **Step 2:** `pnpm test:integration tests/integration/projects-from-template.test.ts` — FAIL.
- [ ] **Step 3:** Implement inside the existing `createBoard` transaction; any failure throws so nothing is kept.
- [ ] **Step 4:** Same command plus `pnpm exec vitest run tests/authz` — PASS.
- [ ] **Step 5:** Commit `feat(projects): boards from templates`.

### Task 6: Save and manage templates

**Files:** Create `src/modules/projects/{template-actions.ts,template-queries.ts}`, `tests/integration/projects-templates.test.ts`, `tests/authz/projects-template-actions.test.ts`. Modify `validators.ts`.

**Interfaces — Consumes:** Task 1 `contentFromBoard`; Task 5 `templateContext`; `boardAccess`.
**Produces:**
```ts
export type TemplateSummary = { id: string; name: string; description: string; dateLabel: string; builtin: boolean; archived: boolean; columns: string[]; tasks: { title: string; dueOffsetDays: number | null; checklist: string[] }[] };
listTemplates(): Promise<TemplateSummary[]>                      // projects.create_board; built-ins first, then custom by name; never archived
listManagedTemplates({ archived }): Promise<TemplateSummary[]>   // projects.manage_templates
previewTemplateFromBoard({ boardId, keyDate }): Promise<{ summary: Pick<TemplateSummary, "columns" | "tasks">; skippedTicketTasks: number }>
saveBoardAsTemplate({ boardId, name, description, dateLabel, keyDate }) -> { id }
updateTemplate({ templateId, name, description, dateLabel })
archiveTemplate({ templateId }), restoreTemplate({ templateId })
```
Saving and previewing need `projects.manage_templates` and `boardAccess` (any member role). Audit: `projects.template_create | template_update | template_archive | template_restore`, target `project_template`, metadata `{ boardId, tasks }` on create. Messages: "There is already a template with that name." (built-in names count), "There are 50 templates already. Archive one first.", "That template is built in and cannot be changed."

- [ ] **Step 1:** Failing tests:
  - on a board with a ticket task, a description, comments, an assignee, a file, an archived task, a removed checklist item and a removed label, the saved content (decrypted) and the preview contain none of them, and `skippedTicketTasks` is 1 (Review Focus 1);
  - `content_enc` does not contain a task title in clear text;
  - HR who is not on the board is refused; a Team Lead who owns the board is refused;
  - `listTemplates` shows built-ins and custom to every staff role, and nothing to an employee;
  - a row whose content cannot be decrypted or does not match the schema is left out of `listTemplates` and refused by `templateContent` (Review Focus 5);
  - duplicate and built-in names are refused; restore into a taken name is refused;
  - no audit row holds a name or title; per-role authz.
- [ ] **Step 2:** `pnpm test:integration tests/integration/projects-templates.test.ts` — FAIL.
- [ ] **Step 3:** Implement. Saving builds a `BoardSnapshot` from live rows only and sets `fromTicket` from `cards.ticket_id`.
- [ ] **Step 4:** Same command plus `pnpm exec vitest run tests/authz` — PASS (`server-actions-guard` included).
- [ ] **Step 5:** Commit `feat(projects): save and manage templates`.

### Task 7: Template screens (after the design gate)

**Files:** Create `src/app/(app)/settings/board-templates/page.tsx`, `src/modules/projects/components/{template-picker,save-template,templates-table}.tsx`. Modify `components/{new-board-form,board-settings}.tsx`, `app/(app)/projects/page.tsx`, `app/(app)/projects/[boardId]/settings/page.tsx`, `app/(app)/settings/page.tsx` (section "Board templates", action `projects.manage_templates`, description "Ready-made boards for work that repeats."), `tests/e2e/projects.spec.ts`.

**Interfaces — Consumes:** Task 5 `createBoard`; Task 6 actions and queries.

- [ ] **Step 1:** Extend the browser test:
  - a Team Lead picks "Offboarding" in New board, sets "Last working day", and the board opens with its tasks and dates, visible on the Calendar;
  - "Create board" stays disabled for a template until the key date is set;
  - HR saves a board as a template: the preview lists the tasks and says "Everyone who can make a board will see these titles and checklist items."; the template then appears in New board;
  - HR archives it on Settings > Board templates and it leaves the list;
  - a Team Lead sees no "Save as template" and gets "not found" at `/settings/board-templates`.
- [ ] **Step 2:** Run it — FAIL.
- [ ] **Step 3:** Build the screens as approved. The key date field is labelled with the template's date label and defaults to today. New board keeps what was typed when the template changes.
- [ ] **Step 4:** Run it — PASS; `pnpm exec vitest run src/ui-conventions.test.ts` — PASS. Check light, dark and phone width.
- [ ] **Step 5:** Commit `feat(projects): template screens`.

### Task 8: Guides, notes and the full check

**Files:** Modify `docs/modules/projects.md` (calendar, templates, hard rules from decisions 3 and 4; "Not built" now only P3), `content/help/**/use-project-boards.md`, `tests/help/{shots,demo-data}.ts`, `CLAUDE.md` (Projects module note), `docs/DEPLOY.md` ("Releasing Projects calendar and templates (once)": migrate, deploy), the spec ("Changes found while building P2").

- [ ] **Step 1:** Update the guides with the real button names; `pnpm help:shots` on a clean local database; reread each guide against its pictures.
- [ ] **Step 2:** `pnpm lint && pnpm typecheck && pnpm test && pnpm test:integration && pnpm build` — PASS, except failures already on the starting commit (name any in the report).
- [ ] **Step 3:** `pnpm test:e2e` — no failure the starting commit does not also have.
- [ ] **Step 4:** One fresh review of the whole branch; fix Critical and Important findings test-first.
- [ ] **Step 5:** Commit `docs(projects): calendar and template guides`. Ask the owner before pushing.
