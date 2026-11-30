# Projects core (phase P1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Boards inside ELEVATE for internal staff (columns, cards, list view, My tasks), with Support desk tickets turned into tasks.

**Architecture:** A new module `src/modules/projects`, tables in the `ops` schema. Pure rules (ordering, roles, due groups) live apart from the database service. Every read and write goes through two gates in `service.ts`: `boardAccess` (membership) and `cardAccess` (membership, or being the card's assignee).

**Tech Stack:** Next.js 16.3, Drizzle, Zod, Supabase Storage, Inngest, `@dnd-kit/core` plus `@dnd-kit/sortable` (the one new dependency), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-27-projects-and-support-design.md` (section "Phase P1: Projects core").

## Global Constraints

- Read `apps/elevate/AGENTS.md`, `CLAUDE.md` and `docs/modules/support-desk.md` first. Paths below are relative to `apps/elevate/`.
- Start from the branch that holds the Support desk (`claude/magical-lumiere-77888e`, or `main` once merged).
- Every action and query: `const user = await requireUser()` first, then `authorize()`, then the board or card gate. Every new action has a matrix row and per-role tests. Guests get nothing; never pass `allowGuest`.
- Zod on the server for every input. `writeAudit()` in the same transaction as each change. Audit rows and notifications carry ids and fixed wording only: no board name, card title, comment or file name. No email.
- Card titles, board names and descriptions, column and label names are plain text. Card descriptions, checklist items and comments are encrypted with `fieldCrypto()`: contexts `card:<cardId>:description`, `card_item:<itemId>`, `card_comment:<commentId>`, `card_comment_rev:<commentId>:<revisionId>`.
- Staff roles (can create boards and be members): `super_admin`, `hr_admin`, `team_lead`, `recruiter`, `executive`.
- Member roles: `owner | editor | viewer`. Viewers read only. At least one owner always.
- Priorities `low | normal | high | urgent`. Default columns: "To do", "In progress", "Done" (Done is marked done).
- Limits: board name 3-80, board description 2,000, card title 3-140, card description 10,000, comment 1-4,000, checklist item 1-200 and 50 per card, 12 columns and 20 labels per board, 10 assignees per card.
- Files: PDF, JPG, PNG, WEBP, DOC, DOCX judged by `sniffFileKind`, 10 MB each, 20 per card, private bucket `project-files`, 60-second audited download links.
- Nothing is deleted: boards, cards and columns are archived; comments and files are marked removed.
- RLS on every new table, no public policies. Generate migrations; do not assume a number (recheck other branches).
- No Supabase Realtime. A board checks for changes on focus and every 20 seconds.
- Every free-text form warns: never include client or patient information.
- UI follows `src/ui-conventions.test.ts` (`PageHeader`, `PageContainer` `canvas` for the board, `TabNav`, `FormDialog`, `EmptyState`, status tokens only). No `loading.tsx` on routes that call `notFound()`.
- Commit locally after tests and a read of the diff. Never push without the owner's OK.

## Decisions made while planning (approved with the build steps)

1. **A VA assigned to a card reads all of its comments, including ones written before they were added.** The card shows "A VA is assigned and can read every comment" to staff. They see title, dates, checklist and comments; never the board's name, the description, labels or files. They can tick checklist items and comment; they cannot move or edit the card.
2. Staff must be board members to be assigned. Anyone else assigned gets the card-only view.
3. Opening a card is recorded in the audit log every time (your choice for tickets, applied here).
4. A task made from a ticket gets the title the handler types (suggested "Follow up HD-1042"). The ticket's subject and description are never copied, because they are encrypted and card titles are not.
5. One open task per ticket. The link is stored on the card only (`cards.ticket_id`), not on the ticket.
6. Comments can be removed by their author or a board owner (text hidden, row kept), so something pasted by mistake can be taken down.
7. Checklist items are encrypted too (the design only named descriptions and comments).
8. Notifications say what happened, not which card: "A task was assigned to you", with a link.
9. Templates (`template_id`) wait for P2.

## Approved designs (no further design gate)

The owner approved all screens on 2026-11-28. Where a task says "after the design gate", that is satisfied.

- **Board:** columns of cards; a card opens in a side panel (assignee, due date, priority, labels, checklist, comments).
- **Handler ticket page:** "Create task from ticket" in the side controls.
- **My tasks:** grouped by due date, with the board name and ticket number on a row.
- **Projects list:** "New board", tabs "My boards" and "All boards" (HR and Super Admin only), "Show archived"; each board card shows open and overdue counts, member initials and your role. All boards shows name, owner and member count with "Join" and "Transfer owner".
- **Board settings:** its own page (`/projects/<boardId>/settings`) with Members (role per person, add, remove), Columns (drag, rename, "Counts as done", add), Labels, and Archive board.
- **List view:** a table (Card, Column, Assigned, Due, Priority), sortable and paged; a row opens the same side panel.
- **VA card view:** title, due date, priority, done or not, checklist, comments, a comment box and the no-patient-data line. Staff see "A VA is assigned and can read every comment." on that card.
- **Decision 1 confirmed:** an assigned VA reads every comment, including earlier ones.

## Review Focus

1. Two people move cards to the same spot, so two ranks are equal: order stays stable and the next move still works. Test in Task 4.
2. A member is removed, deactivated or loses their staff role with the board open: their next read or write is refused and they get no more notifications. Tests in Tasks 3 and 5.
3. A VA assignee must learn nothing beyond the card, and loses it the moment they are unassigned. Test in Task 4.
4. The VA who sent a ticket must learn nothing about the task made from it (thread, ticket page, notifications). Test in Task 10.
5. An archived board or card refuses every write, including a drag that was started before it was archived. Test in Task 4.

---

### Task 1: Pure rules

**Files:** Create `src/modules/projects/rules.ts`, `rules.test.ts`.

**Interfaces — Produces:**
```ts
export type MemberRole = "owner" | "editor" | "viewer";
export type Access = MemberRole | "assignee";
export const STAFF_ROLES: readonly RoleSlug[];
export function rankBetween(before: string | null, after: string | null): string | null; // null = no room, renumber
export function evenRanks(count: number): string[];
export function allows(access: Access, what: "read_board" | "edit_card" | "comment" | "tick" | "manage_board"): boolean;
export type DueGroup = "overdue" | "today" | "this_week" | "later" | "no_date";
export function dueGroup(dueDate: string | null, today: string): DueGroup; // "this_week" = next 7 days
```
- [ ] **Step 1: Write the failing tests**
```ts
const a = rankBetween(null, null)!, b = rankBetween(a, null)!, m = rankBetween(a, b)!;
expect(a < m && m < b).toBe(true);
expect(rankBetween(a, a)).toBeNull();
let low = a; for (let i = 0; i < 200; i++) { const next = rankBetween(low, b)!; expect(low < next && next < b).toBe(true); low = next; }
expect(evenRanks(5)).toEqual([...evenRanks(5)].sort());
expect(allows("viewer", "comment")).toBe(false);
expect(allows("assignee", "tick")).toBe(true); expect(allows("assignee", "comment")).toBe(true);
expect(allows("assignee", "read_board")).toBe(false); expect(allows("assignee", "edit_card")).toBe(false);
expect(allows("editor", "manage_board")).toBe(false);
expect(dueGroup("2026-11-27", "2026-11-28")).toBe("overdue");
expect(dueGroup("2026-11-28", "2026-11-28")).toBe("today");
expect(dueGroup("2026-12-05", "2026-11-28")).toBe("this_week");
expect(dueGroup("2026-12-06", "2026-11-28")).toBe("later");
expect(dueGroup(null, "2026-11-28")).toBe("no_date");
```
- [ ] **Step 2:** `pnpm exec vitest run src/modules/projects` — FAIL (module missing).
- [ ] **Step 3:** Implement. Ranks are base-36 strings compared as text; no dependency.
- [ ] **Step 4:** Same command — PASS.
- [ ] **Step 5:** Commit `feat(projects): ordering and access rules`.

### Task 2: Tables, guards and permissions

**Files:** Create `src/modules/projects/{schema.ts,permissions.ts}`, `drizzle/<next>_projects.sql` and `<next>_projects_guards.sql`, `tests/integration/projects-tables.test.ts`. Modify `src/lib/authz.ts` (register), `tests/authz/matrix.test.ts`, `src/modules/documents/storage.ts` (`BUCKETS.projects = "project-files"`), `scripts/setup-storage.mts`.

**Interfaces — Produces:** tables in `ops`:
`boards(id, name, description, version int, created_by, created_at, updated_at, archived_at)`,
`board_members(board_id, user_id, role)`, `board_columns(id, board_id, name, rank, is_done, archived_at)`,
`cards(id, board_id, column_id, rank, title, description_enc, priority, start_date, due_date, completed_at, ticket_id, due_notified_on, created_by, created_at, updated_at, archived_at)`,
`card_assignees`, `board_labels(id, board_id, name, tone, archived_at)`, `card_labels`, `card_checklist_items(id, card_id, text_enc, rank, done_at, done_by, removed_at)`, `card_watchers`,
`card_comments(id, card_id, author_user_id, body_enc, created_at, removed_at)`, `card_comment_revisions`, `card_events(id, card_id, actor_user_id, kind, from_value, to_value, created_at)`, `card_files(id, card_id, uploaded_by, storage_path, file_name, mime, size_bytes, sha256, created_at, removed_at)`.
Label tones: `neutral | success | warning | info | destructive`.

Permissions:
| Action | Who |
|---|---|
| `projects.create_board` | staff roles, `all` |
| `projects.use` | staff roles, `all` (membership checked in the service) |
| `projects.manage_all` | super_admin, hr_admin, `all` |
| `projects.my_tasks` | all six roles, `own` |

- [ ] **Step 1:** Write failing tests: a board, card, column cannot be deleted; comment text and events cannot be updated; `removed_at` can be set once and not cleared; one unarchived card per `ticket_id`; a column must belong to the card's board (composite foreign key or trigger); matrix rows for the four actions.
- [ ] **Step 2:** `pnpm test:integration tests/integration/projects-tables.test.ts` and `pnpm exec vitest run tests/authz/matrix.test.ts` — FAIL.
- [ ] **Step 3:** Write the schema, `pnpm db:generate`, hand-write the guard migration (pattern: `drizzle/0181_support_guards.sql`), add RLS, the bucket and permissions.
- [ ] **Step 4:** Both commands — PASS.
- [ ] **Step 5:** Commit `feat(projects): tables and permissions`.

### Task 3: Boards, members, columns, labels

**Files:** Create `src/modules/projects/{service.ts,validators.ts,board-actions.ts,board-queries.ts}`, `tests/integration/projects-boards.test.ts`, `tests/authz/projects-actions.test.ts`.

**Interfaces — Consumes:** Task 1 `allows`, `rankBetween`; Task 2 tables.
**Produces:**
```ts
// service.ts (server-only)
boardAccess(executor, user, boardId): Promise<{ board: Board; role: MemberRole }>  // else ForbiddenError; a missing board reads the same
touchBoard(tx, boardId): Promise<void>   // version + 1; every change on a board calls it
staffPeople(executor): Promise<{ userId: string; name: string }[]>
// board-actions.ts
createBoard({ name, description }) -> { id }
updateBoard, archiveBoard, restoreBoard
setMember({ boardId, userId, role }), removeMember
addColumn, renameColumn, moveColumn, setColumnDone, archiveColumn   // archive only when empty; never the last one
addLabel, updateLabel, archiveLabel
joinBoard({ boardId })        // manage_all only: adds self as editor, audits, tells the owners
transferOwnership({ boardId, userId })   // manage_all or an owner
// board-queries.ts
listMyBoards({ archived }), listAllBoards()   // manage_all: names, members, counts; never card data
boardVersion(boardId): number
```

- [ ] **Step 1:** Failing tests:
  - creating gives the creator `owner` and the three default columns;
  - only staff can be added (adding an employee-only account returns "Only staff can join a board.");
  - the last owner cannot be removed or demoted;
  - a non-member, and HR before joining, get ForbiddenError from `boardAccess`; `joinBoard` writes an audit row and one notification to each owner;
  - a removed member, an archived account and a member who lost every staff role are all refused (Review Focus 2);
  - a viewer cannot change columns; an editor cannot change members;
  - `listAllBoards` returns no card titles;
  - a column with cards cannot be archived;
  - per-role authz for each action.
- [ ] **Step 2:** `pnpm test:integration tests/integration/projects-boards.test.ts` — FAIL.
- [ ] **Step 3:** Implement. Actions are thin; rules in `service.ts`.
- [ ] **Step 4:** Same command plus `pnpm exec vitest run tests/authz` — PASS (`server-actions-guard` included).
- [ ] **Step 5:** Commit `feat(projects): boards and members`.

### Task 4: Cards, moving, assigning, checklist

**Files:** Create `src/modules/projects/{card-actions.ts,card-queries.ts}`, `tests/integration/projects-cards.test.ts`. Modify `service.ts`.

**Interfaces — Produces:**
```ts
cardAccess(executor, user, cardId): Promise<{ card: Card; board: Board; access: Access }>
createCard({ boardId, columnId, title }) -> { id }
updateCard({ cardId, title?, description?, priority?, startDate?, dueDate?, labelIds? })
moveCard({ cardId, columnId, beforeCardId: string | null }) -> { resolveTicketId: string | null }
setAssignees({ cardId, userIds })
addItem, tickItem({ itemId, done }), removeItem
archiveCard, restoreCard
// card-queries.ts
getBoard(boardId) -> { board, role, version, columns: [{ id, name, isDone, cards: CardChip[] }], members, labels }
listBoardCards({ boardId, sort, page, pageSize })      // list view
getCard(cardId) -> CardDetail | AssigneeCard           // audits projects.card_view
listMyTasks() -> { group: DueGroup; tasks: { id, title, dueDate, priority, boardName: string | null, ticketRef: string | null }[] }[]
type CardChip = { id; title; priority; dueDate; assignees: { userId; name }[]; items: { done; total }; comments: number; files: number; labels; ticketRef: string | null }
```
`AssigneeCard` is its own type with only `id, title, startDate, dueDate, priority, completed, items, comments` so a board field cannot leak by accident.

- [ ] **Step 1:** Failing tests:
  - description and checklist text are encrypted at rest;
  - moving into a done column sets `completed_at`, moving out clears it; changing a column's done mark updates its cards;
  - equal ranks: set two cards to the same rank by SQL, then `moveCard` between them succeeds and the column is renumbered (Review Focus 1);
  - `moveCard` and every other write on an archived board or card is refused with "This board is archived." (Review Focus 5);
  - a column from another board is refused;
  - staff who are not members cannot be assigned; a VA can;
  - the VA's `getCard` has exactly the `AssigneeCard` keys, `listMyTasks` gives `boardName: null`, `getBoard` is refused, and after unassigning `getCard` is refused (Review Focus 3);
  - the VA can `tickItem` and cannot `updateCard`, `moveCard`, `addItem`;
  - every change bumps `boardVersion` and writes a `card_events` row (ids and values like column or priority, no text); members see this activity in `getCard`, a VA assignee does not;
  - per-role authz for each action.
- [ ] **Step 2:** `pnpm test:integration tests/integration/projects-cards.test.ts` — FAIL.
- [ ] **Step 3:** Implement. `moveCard` locks the column's cards, computes the rank, renumbers with `evenRanks` when there is no room.
- [ ] **Step 4:** — PASS.
- [ ] **Step 5:** Commit `feat(projects): cards and my tasks`.

### Task 5: Comments, mentions, watching, notifications

**Files:** Create `src/modules/projects/{comment-actions.ts,jobs.ts}`, `tests/integration/projects-comments.test.ts`. Modify `card-queries.ts`, `src/inngest/functions.ts` (inside `acknowledgmentReminders`, no new function).

**Interfaces — Consumes:** `cardAccess`; `extractMentions`, `mentionToken` from `@/modules/messages/mentions`; `notify`.
**Produces:** `addComment({ cardId, body })`, `editComment({ commentId, body })`, `removeComment({ commentId })`, `setWatching({ cardId, watching })`, `runCardDueReminders(today: string): Promise<{ told: number }>`.
Notification kinds and wording: `projects.assigned` "A task was assigned to you"; `projects.mention` "You were mentioned on a task"; `projects.comment` "New comment on a task you watch"; `projects.due` "A task of yours is due tomorrow"; `projects.joined` "Someone joined your board". Links: members `/projects/<boardId>?card=<cardId>`, assignees who are not members `/tasks?card=<cardId>`.

- [ ] **Step 1:** Failing tests: bodies encrypted; an edit adds a revision and the newest is shown with "edited"; a removed comment returns no text to anyone; only the author edits; author or owner removes; creator, assignees and commenters watch automatically; a mention of someone who cannot open the card notifies nobody; a removed member stops getting notifications (Review Focus 2); no notification or audit row contains the title or body; the due job tells assignees once per card per due date and skips completed and archived cards; assigning notifies the new person only.
- [ ] **Step 2:** `pnpm test:integration tests/integration/projects-comments.test.ts` — FAIL.
- [ ] **Step 3:** Implement. Rate limit comments with `allowRequest("reportMessage", user.id)`.
- [ ] **Step 4:** — PASS.
- [ ] **Step 5:** Commit `feat(projects): comments and notifications`.

### Task 6: Card files

**Files:** Create `src/modules/projects/{file-actions.ts,send-file.ts,send-file.test.ts}`, `tests/integration/projects-files.test.ts`. Modify `jobs.ts`, `src/inngest/functions.ts` (inside `evidencePurge`).

**Interfaces — Produces:** `requestCardUpload({ cardId, name, mime, size })`, `finalizeCardUpload({ fileId })`, `openCardFile({ fileId }) -> { url }`, `removeCardFile({ fileId })`, `purgeCardUploads(now): Promise<{ purged: number }>`.

- [ ] **Step 1:** Failing tests: wrong bytes, a macro Word file, a mismatched type and an oversize file are refused and removed; the 21st file is refused; a viewer cannot upload; an assignee-only VA cannot open any file; every download is audited; a retry after a failed finalize does not upload twice (`send-file.test.ts`, as `support/components/send-ticket.test.ts`); at most 6 unfinished uploads; the clean-up deletes the row only while still unfinished, then the object (pattern: `support/jobs.ts`).
- [ ] **Step 2:** `pnpm test:integration tests/integration/projects-files.test.ts` — FAIL.
- [ ] **Step 3:** Implement with `getDocumentStorage()`, `sniffFileKind`, `sanitizeFileName`.
- [ ] **Step 4:** — PASS.
- [ ] **Step 5:** Commit `feat(projects): card files`.

### Task 7: Projects list and board settings (after the design gate)

**Files:** Create `src/app/(app)/projects/page.tsx`, `src/modules/projects/components/{board-grid,new-board-form,board-settings}.tsx`, `tests/e2e/projects.spec.ts`. Modify `src/lib/nav.ts` ("Projects", access `projects.use` scope `all`, same group as Support).

**Interfaces — Consumes:** Task 3 actions and queries.

- [ ] **Step 1:** Browser test, part one: HR creates a board, adds a Team Lead as editor, renames a column, adds a label. An employee has no Projects menu item and gets "not found" at `/projects`.
- [ ] **Step 2:** `pnpm exec playwright test tests/e2e/projects.spec.ts --project=chromium` — FAIL.
- [ ] **Step 3:** Build the screens as approved. HR and Super Admin get an "All boards" tab with Join and Transfer.
- [ ] **Step 4:** Same command — PASS; `pnpm exec vitest run src/ui-conventions.test.ts` — PASS.
- [ ] **Step 5:** Commit `feat(projects): board list and settings`.

### Task 8: Board view, side panel, list view (after the design gate)

**Files:** Create `src/app/(app)/projects/[boardId]/page.tsx`, `components/{board-view,card-chip,card-panel,card-list,use-board-refresh}.tsx`. Modify `package.json` (`@dnd-kit/sortable`), `tests/e2e/projects.spec.ts`.

- [ ] **Step 1:** Extend the browser test: add two cards; drag one to "Done" with the keyboard; reorder with "Move to"; open a card, set assignee, due date, a checklist item and a comment; the panel's address is `?card=<id>` and a reload reopens it; the List tab shows both; a second browser's change appears within 30 seconds; a typed but unsent comment survives that refresh.
- [ ] **Step 2:** Run it — FAIL.
- [ ] **Step 3:** Implement. Drag and keyboard as in `recruiting/components/pipeline-board.tsx`, with `SortableContext` for order within a column; every card keeps a "Move to" menu. Panel is `ui/sheet` (full screen on a phone), driven by the `card` search parameter. `useBoardRefresh(boardId, version)` calls `boardVersion` on focus and every 20 s and `router.refresh()` only when it changed. Columns show 25 cards, then "Show more".
- [ ] **Step 4:** Run it — PASS. Check light, dark and phone width in the browser.
- [ ] **Step 5:** Commit `feat(projects): board and card screens`.

### Task 9: My tasks (after the design gate)

**Files:** Create `src/app/(app)/tasks/page.tsx`, `components/{my-tasks,assignee-card}.tsx`. Modify `src/lib/nav.ts` ("My tasks", `projects.my_tasks`), `tests/e2e/projects.spec.ts`.

- [ ] **Step 1:** Extend the browser test: a VA assigned to a card sees it under the right due group with no board name, opens it, ticks an item, comments, and sees no description, files or move controls.
- [ ] **Step 2:** Run it — FAIL.
- [ ] **Step 3:** Implement with the groups Overdue, Today, This week, Later, No date.
- [ ] **Step 4:** Run it — PASS.
- [ ] **Step 5:** Commit `feat(projects): my tasks`.

### Task 10: Tasks from Support tickets

**Files:** Create `src/modules/projects/{ticket-link.ts,ticket-link-actions.ts}`, `tests/integration/projects-ticket-link.test.ts`. Modify `src/app/(app)/support-desk/[ticketId]/page.tsx`, `src/modules/support/components/triage-panel.tsx`, board view (offer to resolve), `tests/e2e/projects.spec.ts`.

**Interfaces — Consumes:** `canHandle` (support service), `boardAccess`, `createCard`'s service, `updateTicket`.
**Produces:** `createCardFromTicket({ ticketId, boardId, columnId, title }) -> { cardId }`; `taskForTicket(ticketId) -> { cardId, boardId, boardName, done } | { hidden: true } | null` (`hidden` for a handler who is not on that board).

- [ ] **Step 1:** Failing tests: needs both handling the ticket and editing the board; the requester is refused and their `getTicket` and notifications contain nothing about the card (Review Focus 4); the card copies no ticket text; a second task for the same ticket is refused ("This ticket already has a task."); `moveCard` into done returns `resolveTicketId` only when the mover can handle the ticket and it is not already resolved; a handler off the board gets `{ hidden: true }`.
- [ ] **Step 2:** `pnpm test:integration tests/integration/projects-ticket-link.test.ts` — FAIL.
- [ ] **Step 3:** Implement. The ticket page gets "Create task from ticket" (board, column, title); closing the card asks "Resolve HD-1042 too?".
- [ ] **Step 4:** — PASS; browser test: handler creates a task, moves it to Done, resolves the ticket.
- [ ] **Step 5:** Commit `feat(projects): tasks from support tickets`.

### Task 11: Guides, notes and the full check

**Files:** Create `docs/modules/projects.md`, `content/help/<category>/{use-project-boards,your-tasks}.md` (audiences: staff roles; all). Modify `content/help/attendance/work-the-support-desk.md`, `tests/help/{shots,demo-data}.ts`, `CLAUDE.md` (module summary), `docs/DEPLOY.md` (migrate, `pnpm storage:setup`, deploy), `docs/RUNBOOK.md` (the due reminder and file clean-up inside existing jobs), `docs/superpowers/specs/2026-11-27-projects-and-support-design.md` (changes found while building).

- [ ] **Step 1:** Write the guides with the real button names; `pnpm help:shots` on a clean local database; reread each guide against its pictures.
- [ ] **Step 2:** `pnpm lint && pnpm typecheck && pnpm test && pnpm test:integration && pnpm build` — PASS, except failures already on the starting commit (date-dependent `client-projects`, `schedule-day-changes`); name any in the report.
- [ ] **Step 3:** `pnpm test:e2e` — no failure that the starting commit does not also have. Built-app browser checks cannot sign in locally without Upstash; say so.
- [ ] **Step 4:** One fresh review of the whole branch; fix Critical and Important findings test-first.
- [ ] **Step 5:** Commit `docs(projects): guides and notes`. Ask the owner before pushing.
