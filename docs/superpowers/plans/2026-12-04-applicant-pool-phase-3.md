# Applicant pool phase 3: interview monitoring — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** HR tracks initial interviews, system checks, client interviews and follow-ups for people in the pool, on the profile and on a day schedule.

**Architecture:** Three new tables in the `talent` schema (`pool_events`, `pool_event_history`, `pool_follow_ups`), actions in a new "use server" file `interview-actions.ts` (permission `pool.interview`, already in `permissions.ts` and the matrix), reads in `interview-queries.ts`, steps shared with the erase in `interviews.ts` (server-only). Branch `claude/elevate-applicant-pool-phase-3`, cut from phase 2 (c01ceae7).

**Spec:** `docs/superpowers/specs/2026-12-04-applicant-pool-design.md` (data model `pool_events` to `pool_follow_ups`, the `/talent-pool/interviews` page, build order step 3).

## Global constraints

- Every exported "use server" function: `requireUser()`, then `authorize(user, "pool.interview")`, then Zod; `writeAudit()` in the same transaction with ids, kinds, outcomes and which fields are filled, never remarks, notes, locations or names.
- RLS on every new table, no public policies. Nothing deleted: events are never deleted, history and follow-ups are append-only; the only change allowed to a history or follow-up row is blanking its text for an erased person (as migration 0189).
- Archived people are read-only ("Restore them first."), erased people are a 404 and vanish from the schedule.
- Times are stored in UTC; HR types a date and time in their own zone (their clock setting, else Arizona); the schedule shows their zone with Manila alongside.
- PageHeader, PageContainer, Alert, EmptyState, status tokens only. Do not run prettier. Fake data only.

## Decisions (my calls)

- Outcomes: every kind has scheduled, confirmed, no_show, rescheduled, cancelled; interviews add pass and fail; system checks add sc_pass, sc_needs_upgrade, sc_mac. A database check keeps each outcome on its own kind.
- An event's time, length, interviewer, client and place can be edited only while it is open (scheduled or confirmed). A finished one stays as it was; HR schedules a new one.
- The client is only for client interviews (database check). The interviewer must be someone who may do interviews (Super Admin, HR Admin or Recruiter, active account).
- A follow-up's day defaults to now; HR may pick an earlier day (up to a year back, never ahead), stored at 12:00 UTC like consent.
- The list gains "SC" (latest system check result), "Follow-ups" (count and last day), an SC filter and sorting by last follow-up.
- `/talent-pool/interviews` is its own menu item ("Pool interviews") under Recruiting (navigation rule).

## Review focus

1. A day boundary in the viewer's zone: an interview at 23:30 Arizona shows on that Arizona day, not the next UTC day.
2. Changing an outcome on someone archived or erased meanwhile is refused, and two outcome changes at once do not both write history from the same "from" (row lock).
3. Erase blanks remarks, places and notes in all three tables, and nothing else can change them.
4. A system check outcome on an interview (or pass on a system check) is refused by the server and by the database.
5. The schedule never shows an erased or archived person.

## Tasks

### Task 1: constants, validators, schema, migration 0193

- Files: `constants.ts` (+ tests), `validators.ts` (+ tests), `schema.ts`, `drizzle/0193_talent_pool_interviews.sql` (generated) and `0194_talent_pool_interviews_guards.sql` (custom), `tests/integration/talent-pool-schema.test.ts`.
- Produces: `POOL_EVENT_KINDS`, `POOL_EVENT_KIND_LABELS`, `POOL_OUTCOMES`, `POOL_OUTCOME_LABELS`, `outcomesFor(kind)`, `isOpenOutcome(o)`, `FOLLOW_UP_ABOUT(+_LABELS)`, `FOLLOW_UP_CHANNELS(+_LABELS)`, `SC_RESULTS`; `eventSchema`, `outcomeSchema`, `followUpSchema`; tables `poolEvents`, `poolEventHistory`, `poolFollowUps`.
- Tests: outcomesFor per kind; validators refuse a bad time, minutes outside 5-480, a client on a non-client event, a future follow-up day; database refuses a wrong outcome for the kind, deleting an event, changing an event's person or kind, updating history or follow-ups, and allows blanking only for an erased person.

### Task 2: actions and erase

- Files: `interview-actions.ts` ("use server": `scheduleEvent`, `updateEvent`, `setEventOutcome`, `logFollowUp`), `interviews.ts` (server-only: `eraseInterviewTextInTx`), `actions.ts` erase calls it, `tests/integration/talent-pool-interviews.test.ts`, `tests/authz/talent-pool-actions.test.ts` (4 cases, MANAGERS).
- Tests: schedule in the viewer's zone stores the right UTC instant; outcome change writes history and refuses the same outcome and a wrong-kind outcome; a finished event cannot be edited; archived person refused; interviewer who may not interview refused; follow-up stored; erase blanks the text; audit rows carry no remark text.

### Task 3: reads and pages

- Files: `interview-queries.ts` (`listApplicantInterviews(applicantId)`, `listInterviewDay({ day, kind })`), `queries.ts` (list columns, SC filter, follow-up sort), `filters.ts` (+ test), components `interview-forms.tsx`, pages `/talent-pool/interviews/page.tsx`, profile sections, list columns, `lib/nav.ts`.
- Tests: integration for the day window in a zone and the list's SC and follow-up fields; filters round-trip.

### Task 4: docs, e2e, build, review

- `docs/modules/talent-pool.md`, e2e: HR schedules a system check from the profile, records "Needs an upgrade", logs a follow-up, sees it on the interviews page. Lint, typecheck, unit, integration, build, whole-branch review, fixes, commit.
