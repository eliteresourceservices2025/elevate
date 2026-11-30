# Projects timeline (phase P3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Status: the build steps and the screens were approved by the owner on 2026-11-29. Built on 2026-11-29; not pushed.**

**Goal:** A Timeline view on every board: a bar per task from its start date to its due date, which can be moved and resized.

**Architecture:** Everything stays in `src/modules/projects`. Pure rules (the shown range, where a bar sits, how a drag changes dates) live apart from the database. Dates are saved through the existing `updateCard` action, which gains one rule so a start date can never end up after the due date. No new table, migration, permission or job.

**Tech Stack:** Next.js 16.3, Drizzle, Zod, `date-fns`, `@dnd-kit/core`, CSS grid, Vitest, Playwright. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-27-projects-and-support-design.md` (section "Phase P3: Timeline (Gantt)" and the change sections after it).

## Global Constraints

- Read `apps/elevate/AGENTS.md`, `CLAUDE.md` and `docs/modules/projects.md` first. Paths below are relative to `apps/elevate/`.
- Start from the branch that holds P2 (`claude/adoring-mahavira-87f972`, or `main` once merged).
- Every action and query: `const user = await requireUser()` first, then `authorize()`, then the board gate. Every new query has per-role tests. Never pass `allowGuest`.
- Zod on the server for every input. Audit rows keep ids and slugs only.
- Dates are plain days (`yyyy-mm-dd`); never turn one into an instant. "Today" is `todayFor(db, user.id)`. Weeks start on Sunday.
- No new table, bucket, job or Realtime. The timeline uses the same 20-second board check as the other views.
- No dependency lines in this version (spec).
- UI follows `src/ui-conventions.test.ts`; status colours are tokens; no `loading.tsx` on routes that call `notFound()`.
- Every free-text form warns: never include client or patient information.
- Commit locally after tests and a read of the diff. Never push without the owner's OK.

## Decisions made while planning (approved with the build steps)

1. **Two zooms.** "Weeks" shows 4 weeks, one column per day. "Months" shows 26 weeks (about 6 months), one column per week. The arrows move one week, or four weeks; "Today" returns.
2. **A task with only a due date is a one-day mark on that day; one with only a start date, on the start day.** Tasks with neither are listed below under "No dates" and can be given dates with "Change dates".
3. **A start date can never be after the due date** (the rule P1 left for this phase). Changing one date past the other moves the other to the same day. Sending both the wrong way round is refused: "The start date is after the due date." This also applies on the calendar and in the task panel.
4. A task already saved with its start after its due date is drawn as one day on the due date, marked "Check dates". Nothing is rewritten by itself.
5. **Dragging a bar moves both dates by the same number of days.** Dragging its left end changes the start date; its right end, the due date. A drag snaps to whole days in both zooms. "Change dates" (a small form) is the keyboard and screen-reader way.
6. Group by **Column** (board order, the default) or **Assignee** (by name, "Nobody assigned" last). A task with several assignees shows under each.
7. Finished tasks are shown muted and struck through. Overdue ones are marked, as on the calendar.
8. Each group shows 25 tasks, then "Show more".
9. Viewers and archived boards: read only.
10. On a phone the timeline is a list by group, each task with its dates and "Change dates"; no bars.

## Approved screens (no further design gate)

Mock-ups: https://claude.ai/artifact/2WSzhXeBomCeqawttpwGak. Where a task says "after the design gate", that is satisfied.

- **Timeline tab:** `Board | List | Calendar | Timeline`. Arrows, "Today", the shown range, "Weeks | Months", "Group by". Task names in a left column, bars on a day or week grid, a line on today. A task name opens the side panel. Each row has "Change dates". "No dates" list below.
- **Change dates:** a form with "Start date", "Due date", "Save dates".
- **Phone:** groups with their tasks and date ranges.

## Review Focus

1. A drag or resize that would put the start after the due date (right end pulled left of the start): the result is a one-day bar, never a refused or reversed one. Test in Task 1 and Task 5.
2. A bar that begins before the shown range or ends after it: it is cut at the edge, shows that it continues, and dragging it changes the real dates by the dragged days, not the cut ones. Test in Task 1 and Task 5.
3. Month ends, year ends and 29 February in both zooms, for a viewer in any time zone: columns and bars sit on the exact days. Test in Task 1.
4. A drag that ends after the board was archived, or after the connection dropped: a message, and the bar goes back. Test in Task 5.
5. A board with many tasks (200) across the range: the page stays usable and every task is reachable by keyboard. Test in Task 4.

---

### Task 1: Pure rules for the timeline

**Files:** Create `src/modules/projects/timeline.ts`, `timeline.test.ts`.

**Interfaces — Produces:**
```ts
export const ZOOMS = ["weeks", "months"] as const;
export type Zoom = (typeof ZOOMS)[number];
export function parseZoom(value: unknown): Zoom;                         // anything else is "weeks"
export function rangeFor(from: unknown, zoom: Zoom, today: string): { first: string; last: string; days: number }; // Sunday-aligned; 28 or 182 days; a bad or out-of-range `from` starts at today's week minus one week
export function shiftFrom(first: string, zoom: Zoom, direction: -1 | 1): string; // one week or four weeks
export function barFor(dates: { startDate: string | null; dueDate: string | null }, range: { first: string; last: string; days: number }):
  { offset: number; length: number; cutStart: boolean; cutEnd: boolean; reversed: boolean } | null; // null: no dates, or wholly outside
export type Grab = "move" | "start" | "end";
export function dragged(dates: { startDate: string | null; dueDate: string | null }, grab: Grab, days: number): { startDate: string | null; dueDate: string | null };
export function orderedDates(current: { startDate: string | null; dueDate: string | null }, change: { startDate?: string | null; dueDate?: string | null }):
  { ok: true; startDate: string | null; dueDate: string | null } | { ok: false; error: string };
```

- [ ] **Step 1: Write the failing tests**
```ts
expect(rangeFor("2026-12-02", "weeks", "2026-11-29")).toEqual({ first: "2026-11-29", last: "2026-12-26", days: 28 });
expect(rangeFor("nonsense", "months", "2026-11-29")).toMatchObject({ first: "2026-11-22", days: 182 });
expect(barFor({ startDate: "2028-02-28", dueDate: "2028-03-01" }, rangeFor("2028-02-27", "weeks", "2028-02-27"))).toMatchObject({ offset: 1, length: 3 });
expect(barFor({ startDate: "2026-11-01", dueDate: "2026-12-01" }, rangeFor("2026-11-29", "weeks", "2026-11-29"))).toMatchObject({ offset: 0, length: 3, cutStart: true, cutEnd: false });
expect(barFor({ startDate: null, dueDate: "2026-12-04" }, rangeFor("2026-11-29", "weeks", "2026-11-29"))).toMatchObject({ offset: 5, length: 1 });
expect(barFor({ startDate: "2026-12-09", dueDate: "2026-12-04" }, rangeFor("2026-11-29", "weeks", "2026-11-29"))).toMatchObject({ offset: 5, length: 1, reversed: true });
expect(barFor({ startDate: null, dueDate: null }, rangeFor("2026-11-29", "weeks", "2026-11-29"))).toBeNull();
expect(dragged({ startDate: "2026-12-01", dueDate: "2026-12-03" }, "move", 30)).toEqual({ startDate: "2026-12-31", dueDate: "2027-01-02" });
expect(dragged({ startDate: "2026-12-01", dueDate: "2026-12-03" }, "end", -10)).toEqual({ startDate: "2026-12-01", dueDate: "2026-12-01" });
expect(dragged({ startDate: "2026-12-01", dueDate: "2026-12-03" }, "start", 10)).toEqual({ startDate: "2026-12-03", dueDate: "2026-12-03" });
expect(dragged({ startDate: null, dueDate: "2026-12-03" }, "start", -2)).toEqual({ startDate: "2026-12-01", dueDate: "2026-12-03" });
expect(dragged({ startDate: null, dueDate: "2026-12-03" }, "move", 1)).toEqual({ startDate: null, dueDate: "2026-12-04" });
expect(orderedDates({ startDate: "2026-12-10", dueDate: "2026-12-12" }, { dueDate: "2026-12-05" })).toEqual({ ok: true, startDate: "2026-12-05", dueDate: "2026-12-05" });
expect(orderedDates({ startDate: "2026-12-01", dueDate: "2026-12-05" }, { startDate: "2026-12-09" })).toEqual({ ok: true, startDate: "2026-12-09", dueDate: "2026-12-09" });
expect(orderedDates({ startDate: null, dueDate: null }, { startDate: "2026-12-09", dueDate: "2026-12-01" })).toEqual({ ok: false, error: "The start date is after the due date." });
```
- [ ] **Step 2:** `pnpm exec vitest run src/modules/projects/timeline.test.ts` — FAIL (module missing).
- [ ] **Step 3:** Implement with `date-fns` on `parseISO` dates.
- [ ] **Step 4:** Same command — PASS.
- [ ] **Step 5:** Commit `feat(projects): timeline rules`.

### Task 2: The date rule on the server

**Files:** Modify `src/modules/projects/card-actions.ts`, `tests/integration/projects-cards.test.ts`.

**Interfaces — Consumes:** `orderedDates`. `updateCard`'s signature is unchanged.

- [ ] **Step 1:** Failing tests: a due date before the start moves the start with it and records both `start_date` and `due_date` events; a start after the due moves the due; both reversed is refused and nothing changes; clearing either date changes only that one; a saved reversed pair is left alone by a title change.
- [ ] **Step 2:** `pnpm test:integration tests/integration/projects-cards.test.ts` — FAIL.
- [ ] **Step 3:** Apply `orderedDates` inside `updateCard`'s transaction, only when a date is in the input.
- [ ] **Step 4:** — PASS.
- [ ] **Step 5:** Commit `feat(projects): a start date is never after the due date`.

### Task 3: Timeline data

**Files:** Modify `src/modules/projects/{card-queries.ts,validators.ts}`, `tests/authz/projects-cards-actions.test.ts`. Create `tests/integration/projects-timeline.test.ts`.

**Interfaces — Produces:**
```ts
export type TimelineCard = { id: string; title: string; priority: Priority; startDate: string | null; dueDate: string | null; done: boolean; columnId: string; assignees: Person[]; ticketRef: string | null };
export type TimelineView = { zoom: Zoom; first: string; last: string; days: number; today: string; columns: { id: string; name: string }[]; dated: TimelineCard[]; undated: TimelineCard[] };
getTimeline({ boardId, from, zoom }): Promise<TimelineView>
```
`dated` holds live cards whose bar touches the range, in board order. `undated` holds live, not finished cards with neither date.

- [ ] **Step 1:** Failing tests: a card that only overlaps an edge is included, one wholly outside is not; reversed dates are included by their due date; archived cards are left out; a viewer reads; a non-member, a removed member and a VA assignee get ForbiddenError; per-role authz.
- [ ] **Step 2:** `pnpm test:integration tests/integration/projects-timeline.test.ts` — FAIL.
- [ ] **Step 3:** Implement, selecting only what `TimelineCard` needs.
- [ ] **Step 4:** Same command plus `pnpm exec vitest run tests/authz` — PASS.
- [ ] **Step 5:** Commit `feat(projects): timeline data`.

### Task 4: Timeline screen (after the design gate)

**Files:** Create `src/modules/projects/components/{timeline-view,timeline-row,change-dates}.tsx`. Modify `src/app/(app)/projects/[boardId]/page.tsx`, `tests/e2e/projects.spec.ts`.

**Interfaces — Consumes:** `getTimeline`, `barFor`, `shiftFrom`, `updateCard`, `useRun`.

Address: `/projects/<boardId>?view=timeline&zoom=weeks|months&from=yyyy-MM-dd&group=column|assignee`, plus `&card=<id>`; closing the panel returns to the same address.

- [ ] **Step 1:** Extend the browser test: the Timeline tab shows a task with both dates across the right days; "Change dates" by keyboard only moves it; setting a due date before the start moves both; arrows, "Today", the zoom and the grouping change the address; grouping by assignee shows "Nobody assigned"; a task without dates is under "No dates" and gets a bar once dated; a viewer has no "Change dates"; at phone width there is a list and no bars; with 30 tasks in one column 25 show, then "Show more", and the last is reachable by keyboard.
- [ ] **Step 2:** `pnpm exec playwright test tests/e2e/projects.spec.ts --project=chromium` — FAIL.
- [ ] **Step 3:** Build it. A table: row header = task, one cell holding the grid and the bar. Each bar has text for screen readers "<title>, <start> to <due>". The page scrolls sideways inside its own box; the task column stays put.
- [ ] **Step 4:** — PASS; `pnpm exec vitest run src/ui-conventions.test.ts` — PASS. Check light, dark and phone width.
- [ ] **Step 5:** Commit `feat(projects): timeline view`.

### Task 5: Drag and resize (after the design gate)

**Files:** Modify `components/{timeline-view,timeline-row}.tsx`, `tests/e2e/projects.spec.ts`.

**Interfaces — Consumes:** `dragged`.

- [ ] **Step 1:** Extend the browser test: dragging a bar moves both dates and they stay after a reload; dragging the right end changes only the due date; the left end only the start; pulling the right end left of the start gives a one-day bar; a bar cut at the left edge dragged right by 2 days moves its real start by 2; a drag with the connection dropped, and one after the board is archived, show a message and the bar goes back; a drag of less than half a day sends nothing.
- [ ] **Step 2:** Run it — FAIL.
- [ ] **Step 3:** `@dnd-kit/core` with three handles per bar (mouse and touch only); days = round(delta.x / day width). While saving, the timeline is `aria-busy` and ignores new drags, as the calendar does.
- [ ] **Step 4:** — PASS.
- [ ] **Step 5:** Commit `feat(projects): drag and resize on the timeline`.

### Task 6: Guides, notes and the full check

**Files:** Modify `docs/modules/projects.md` ("Not built" loses Timeline), `content/help/projects/use-project-boards.md`, `tests/help/shots.ts`, `CLAUDE.md` (Projects note), `docs/DEPLOY.md` ("no migration"), the spec ("Changes found while building P3").

- [ ] **Step 1:** Update the guide with the real button names and take its pictures; reread it against them.
- [ ] **Step 2:** `pnpm lint && pnpm typecheck && pnpm test && pnpm test:integration && pnpm build` — PASS, except failures already on the starting commit (name any).
- [ ] **Step 3:** `pnpm exec playwright test tests/e2e/projects.spec.ts tests/e2e/support-desk.spec.ts --project=chromium` — PASS.
- [ ] **Step 4:** One fresh review of the whole branch; fix Critical and Important findings test-first.
- [ ] **Step 5:** Commit `docs(projects): timeline guide`. Ask the owner before pushing.
