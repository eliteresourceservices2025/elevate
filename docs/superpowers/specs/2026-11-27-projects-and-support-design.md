# Plan: Projects (boards) and the Support desk (tickets) in ELEVATE

## Context

The executives want a project-management tool inside ELEVATE (Trello/Asana/ClickUp-style) for HR projects, and a ticketing desk so VA reports (time problems, broken devices, internet or power outages, sign-in, Jibble) are organized instead of scattered. Today ELEVATE has three thin, separate inboxes. **Contact support** (`ops.support_requests`: open/closed, emailed to the helpdesk mailbox, no replies or assignee). **Tech issue reports** (`time.tech_issue_reports`: open/handled, notifies lead + HR). **Privacy incidents** (the only one with a reply thread). The only board is the recruiting pipeline (`@dnd-kit/core`, column only, no card order).

**Decided with the owner (this conversation):**
- Boards are for **internal staff only** (HR, Executive, Team Lead, Recruiter, Super Admin). VAs never run boards.
- One **Support desk replaces both** Contact support and Tech issue reports, and old open items are carried over.
- Tickets are **routed by category**. Time and internet/power tickets go to the VA's attendance lead or team lead, and HR can step in. Device, sign-in, Jibble/Tracker and other tickets go to **support agents**, people a Super Admin picks (flag), plus HR Admin and Super Admin.
- **Response targets (SLA)** come from priority. Overdue tickets are flagged and the handler and HR are told.
- **In-app only**: ticket text never goes by email (the digest carries counts and a link).
- Boards are **members only**. HR Admin and Super Admin see board names and members to manage them, but must join to read cards. Joining is audited and the owner is told.
- A handler can **create a board task from a ticket**. The two link both ways, closing the task can resolve the ticket, and the VA never sees the board.
- Board features: core cards, List + Calendar views + My tasks, templates, and a Timeline (Gantt). All of them, phased.
- UI: **card opens in a side panel** (option A). The **handler queue is a list with reply-due timers** (option A).
- Names: **Projects** (`/projects`), **My tasks** (`/tasks`), **Support** (`/support`, the same address as today), **Support desk** (`/support-desk`, handlers).
- Approach: **native ELEVATE modules**. The reference repos are for ideas only. Kan is AGPL, so no code is copied from it.
- Order: **Support desk first**, then Projects in three phases.

## Phase S1: Support desk (module `src/modules/support`, extended)

**Data (schema `ops`, migration 0180+, RLS on, no public policies):**
- `support_tickets`
  - Reference `HD-0001` (sequence), requester, `category` (`hours | tracker_app | device | internet_power | sign_in | other`). Owner decision 2026-11-27: the tiles read **My hours** ("Clock-in, breaks, missing hours"), **Time tracker app** ("ELEVATE Tracker or Jibble not working"), Device, Internet or power, Sign-in and Other.
  - Subject and body are encrypted with `fieldCrypto`, context `support_ticket:<id>`.
  - `priority` (`low | normal | high | urgent`), `status` (`new | open | waiting_on_requester | resolved | closed`), `route` (`lead | desk`), assignee.
  - `work_date`: the day affected, for time and internet tickets.
  - Optional links: `correction_id`, `extra_request_id`, `card_id`.
  - `first_reply_due_at`, `first_replied_at`, `resolved_at`, `archived_at`.
  - Check constraints keep status and its timestamps consistent, following the `privacy_incidents` pattern.
- `support_ticket_messages`
  - Insert-only (trigger). `kind` is `reply | internal_note`, and an internal note is never shown to the requester. The body is encrypted.
- `support_ticket_events`
  - Append-only history of status, priority and assignee changes.
- `support_ticket_files`
  - Screenshots, JPEG/PNG only, 3 × 5 MB. This reuses the evidence upload flow (`attendance` evidence validation and `evidence-field.tsx`, generalized rather than copied).
  - Private bucket `support-files`, added to `BUCKETS` and `pnpm storage:setup`. Files are deleted 90 days after close, like time evidence.
- `support_settings`
  - SLA targets per priority. Defaults: urgent 1 h, high 4 h, normal 24 h, low 72 h, in calendar hours (my call; business hours later if wanted).
- New flag `core.users.support_agent`, set by a Super Admin, with the same pattern as the privacy officer flag (`alsoFlag`).

**Permissions** (`support/permissions.ts` plus a row in `tests/authz/matrix.test.ts` for each):
- `support.create`: all roles, own.
- `support.view`: own for everyone; team for team leads (time chain); all for HR Admin, Super Admin and support agents.
- `support.handle`:
  - lead-routed tickets: team scope through `timeChainUserIds`;
  - desk tickets: support agents;
  - everything: HR Admin and Super Admin.
- `support.manage_settings`: Super Admin and HR Admin.
- Nobody handles their own ticket.

**Submission times (owner decision 2026-11-27):**
- Every ticket, reply, internal note and status change shows its server-stamped time in **both Arizona and Manila, for every viewer**, for example "Submitted Thu Nov 27, 2:14 PM AZ · Fri Nov 28, 5:14 AM Manila".
- The desk list shows both compactly ("2:14 PM AZ / 5:14 AM MNL"), with the full date in the tooltip and in exports.
- One shared `DualZoneTime` component built on `src/lib/time.ts`. The company zone and Manila come from there, never hardcoded.
- Stored as UTC `timestamptz` from the server clock only.
- "Day affected" on My hours tickets is the VA's shift day in their own zone, the same rule as schedules.

**Routing:**
- My hours and internet/power tickets go to `timeNoticeUserIds()` (attendance lead first, then the manager chain), with HR always able to take over.
- Other categories go to support agents plus HR.
- Unassigned tickets show under "Unassigned".

**Pages:**
- `/support` (everyone): category tiles, then a form with the subject, a description (`MarkdownField`), the day affected (time tickets) and screenshots. It shows the no-patient-data warning. For a time ticket it shows a "Request a time correction" link that opens the existing correction flow with the ticket linked. Below the form: "Your tickets" with the thread view.
- `/support-desk` (handlers): a list with Mine, Unassigned and All open, filters (category, priority, status), a "Reply due" column that turns red when overdue, and paging (`PagerLinks`). The ticket page shows the thread, internal notes, a side panel (status, priority, assignee, links), and buttons for "Create task from ticket" (enabled in P1) and "Request correction".
- `/settings/support`: SLA targets and support agents.

**Behaviour:**
- `notify()` inside the transaction for new tickets, replies, assignment and overdue. Links are relative, and notifications carry no ticket text.
- A reply from the requester moves a `waiting_on_requester` ticket back to `open`.
- The overdue check runs inside an existing 30-minute sweep. No new frequent job. If a new function is unavoidable, it goes in both `src/inngest/functions.ts` and `health/registry.ts`, wrapped in `track()`.
- Every change writes `writeAudit()` with ids only, and every decrypt is audited.
- Time corrections, extra hours and make-up hours stay exactly as they are. A ticket only links to them.

**Migration of the old inboxes:**
- Carry open `support_requests` and `tech_issue_reports` into tickets: `sign_in` becomes sign-in, `time_clock` and `clock` become My hours, `jibble` becomes Time tracker app, `device` becomes device, `internet_power` becomes internet/power. Original submission times are kept.
- Keep the old tables read-only, not dropped.
- Find every reader of `tech_issue_reports` (hours review, My day, dashboard) and point it at tickets with `work_date`, so a reported outage still shows on that day's hours review.
- The `/support` page is replaced. The "Report an issue" entry on Attendance opens `/support` with the category preselected.
- People who can't sign in can't file a ticket, so keep a "Can't sign in?" note on the sign-in page with the existing `SUPPORT_EMAIL` mailto (my call).

**Dashboard:** a counts-only widget ("3 tickets waiting for you · 1 overdue").

## Phase P1: Projects core (new module `src/modules/projects`)

**Data (schema `ops`, RLS on):**
- `boards`: name, description, owner, `template_id`, `archived_at`.
- `board_members`: `owner | editor | viewer`, staff roles only (checked on add).
- `board_columns`: name, `rank`, `is_done`.
- `cards`
  - Board, column, `rank`, plain title, and an encrypted description.
  - `priority`, `start_date`, `due_date` (date only), `completed_at`, `ticket_id`, `archived_at`.
- Cards' related tables:
  - `card_assignees`, `board_labels` + `card_labels`, `card_checklist_items` (rank, done), `card_watchers`;
  - `card_comments`: insert-only, encrypted, an edit adds a revision as in Messages;
  - `card_events`: append-only activity;
  - `card_files`: private bucket `project-files`, the PDF/JPG/PNG/WEBP/DOC/DOCX allowlist through `sniffFileKind` and the 3-step `requestUpload` → `finalizeUpload` pattern.
- **Ordering:** a lexicographic rank string, using a small in-house helper (no dependency). Moving a card updates one row.

**Permissions:**
- `projects.create_board`: Super Admin, HR Admin, Executive, Team Lead and Recruiter.
- `projects.use`: the same roles, plus membership checked on every read and write in `projects/service.ts`, as Messages does.
- `projects.manage_all`: HR Admin and Super Admin. List all boards, archive, transfer ownership, join (audited, owner notified).
- Employee: none.
- A VA can be **assigned** to a card and then sees only that card (title, dates, checklist, comments) in My tasks, never the board (my call; gives "VAs act on a task" without board access).

**UI** (reuse `PageHeader`, `PageContainer` `canvas`, `TabNav`, `FormDialog`, `EmptyState`, `person-picker`, `MarkdownField`, `use-drag-scroll`, `ui/sheet`, `ui/table`):
- `/projects`: board grid, "New board" (blank or template in P2), archived filter.
- `/projects/[boardId]`: `TabNav` Board | List | Calendar | Timeline, where Calendar and Timeline appear in later phases.
- Board view: drag and drop with `@dnd-kit/core` plus `@dnd-kit/sortable` (new dependency, same family) for in-column order. Every card keeps a "Move to" fallback, as in `recruiting/components/pipeline-board.tsx`, for keyboard and screen-reader use.
- Side-panel card detail (`ui/sheet`, full screen on phones), opening at the card's own address via `nuqs` `?card=`.
- List view: sortable, paged.
- `/tasks`: My tasks across boards, grouped Overdue / Today / This week / Later.
- Ticket link:
  - "Create task from ticket" on `/support-desk` asks for a board and column, then creates a card with a "From ticket HD-xxxx" label.
  - Closing the card offers to resolve the ticket.
  - The VA sees only the ticket.
- Live updates: the board refreshes on focus and every 20 s through a cheap board version check. No Supabase Realtime, because that exception is owner-approved for Messages only. Ask before extending it.
- Notifications: assigned, @mentioned, comment on a watched card, due tomorrow (added to an existing daily job). Counts only in the digest.

## Phase P2: Calendar view and templates
- Calendar: a month grid of cards by due date (custom grid; `ui/calendar` is only a date picker). Drag a card to change its due date.
- Templates: `board_templates` holding Zod-validated JSON (columns, labels, starter cards with relative due offsets).
- Built-in templates: New client onboarding wave, Policy rollout, Hiring drive, Offboarding.
- HR and Super Admin manage templates, and anyone who can create a board can use them.

## Phase P3: Timeline (Gantt)
- A custom CSS-grid timeline (week and month zoom) with bars from `start_date` to `due_date`, grouped by column or assignee.
- Drag or resize a bar to change its dates, with a keyboard date-edit fallback.
- No dependency lines in v1.

## Docs and conventions (every phase)
- Design doc at `docs/superpowers/specs/2026-11-27-projects-and-support-design.md`.
- Module notes `docs/modules/support-desk.md` and `docs/modules/projects.md`, plus hard-rule summaries in `CLAUDE.md`.
- Navigation in `src/lib/nav.ts`. Each menu item gets its own page and its own `access` rules.
- Help center guides (`apps/elevate/content/help`), with pictures from `pnpm help:shots`. `docs/RUNBOOK.md` is updated for the overdue sweep.
- Copy: "contractor/VA", never "employee" in VA-facing text. Board and ticket screens repeat the no-patient-data rule.

## My calls to confirm while reading
1. Card **titles are plain** (for sorting and search); descriptions, comments and ticket text are encrypted. Titles of sensitive HR cards should stay neutral.
2. SLA targets in **calendar hours** for v1.
3. Ticket attachments are **screenshots only** (JPEG/PNG).
4. Boards refresh by **polling**, not Realtime.
5. VAs assigned to a card see **only that card** in My tasks.

## Verification (each phase)
- `pnpm lint && pnpm typecheck && pnpm test`. Every new action gets a matrix row and a per-role authz test for all 6 roles. `server-actions-guard.test.ts` and `ui-conventions.test.ts` must pass.
- `pnpm test:integration`: encryption round-trips, insert-only triggers, status checks, routing (lead vs desk, no self-handling), SLA overdue marking, migration of the old inboxes, rank moves.
- `pnpm test:e2e` happy paths:
  - a VA files a time ticket, the lead replies, the VA replies, the ticket is resolved;
  - a handler creates a task from a ticket;
  - board create → card drag → side panel edit.
- `pnpm build`, then check the built app in the browser preview (both themes, phone width).
- Run a code review and fix before each commit, and never push without the owner's OK.

## Approaches considered

1. **Native `support` and `projects` modules in ELEVATE (picked by the owner).** One sign-in, the same permissions, audit and encryption, and tickets can link to leads and time records. Most work to build.
2. **A separate open-source app (for example Kan) beside ELEVATE.** Boards sooner, but weaker control over privacy and security, and no link to time or leads. Kan is AGPL.
3. **A paid tool (Asana, ClickUp, Jira) linked by API.** Little to build, but a cost per seat and ticket data leaves ELEVATE.

## Goals and non-goals

- **Goals:** one place for VAs to report problems and follow the answer; handlers know what is theirs and what is overdue; executives and HR can plan HR projects.
- **Non-goals in this version:** client access, VA-run boards, ticket email, business-hours SLA, timeline dependency lines, live (Realtime) boards.
- **Would count as failure:** VAs still reporting in three places, ticket or card text leaving ELEVATE, patient details being invited by the design.

## Status

Design approved 2026-11-27. Support desk build steps written, waiting for review. Nothing is built.

## Changes found while planning (2026-11-27)

- **Correction:** `src/modules/reports` already gives support requests, tech issues, time corrections, extra hours, make-up hours and time off an encrypted message thread (owner request 2026-11-25). Privacy incidents are not the only thread. Ticket threads replace it for support and tech issues, with old messages re-encrypted into tickets. The other four keep it.
- Tech issue reports require a screenshot today. The desk keeps that for My hours, Time tracker app, Device and Internet or power.
- Hours review does not read tech issue reports, so nothing there needs repointing.
- Permissions are `support.create`, `support.handle`, `support.handle_desk`, `support.manage_settings` and `support.designate_agent`. Reading follows from being the requester or a handler, so there is no `support.view`.
- The overdue check is its own 30-minute job (`support-sweep`).
- Only the correction link is built (no extra-hours link) and there is no export. "Create task from ticket" and `card_id` arrive with Projects (P1).
- Closed history from the old inboxes stays in the database but is no longer on screen.
- Build steps: `docs/superpowers/plans/2026-11-27-support-desk.md`.

## Changes found while building Projects core (P1, 2026-11-28)

- `boards` has no owner column: ownership is the `owner` member role, and a board may have several until a transfer.
- Owners and editors change columns and labels; members, name, description and archive are for owners (archive also for HR and Super Admin).
- Removing a member also removes their assignments on that board. The person who sent a ticket cannot be assigned to its task.
- An assignee who is not a member loses an archived card. My tasks lists open tasks only.
- "From ticket HD-xxxx" shows as a tag on the card, not as a board label.
- Marking a card done by changing a column's **Counts as done** does not ask to resolve a ticket; moving the card does.
- `@dnd-kit/sortable` was added. The card's address is the `card` search parameter (no `nuqs`).
- After the review (owner decision 2026-11-28): removing a card file destroys the stored file; any member can leave a board; a card view is audited once per 10 minutes per person.
- Build steps: `docs/superpowers/plans/2026-11-28-projects-core.md`. Module notes: `docs/modules/projects.md`.

## Changes found while planning P2 (approved 2026-11-28)

- Built-in templates are code and cannot be edited; custom ones are made with "Save as template" from a board and managed on Settings > Board templates. There is no separate template editor.
- A template keeps columns, labels, tasks, priorities, checklists and due offsets from one key date. It never keeps descriptions, comments, files, assignees or tasks made from tickets. Its contents are encrypted.
- `boards.template_id` is not added; the audit row records the template.
- Build steps: `docs/superpowers/plans/2026-11-28-projects-calendar-and-templates.md`.

## Changes found while building P2 (2026-11-28)

- Built as planned. The preview before saving a template is a server action (the form needs it in the browser).
- Settings > Board templates marks a saved template that cannot be read, so it can be archived.
- The calendar waits for a change to save before the next drag. On a phone the drag hint is not shown.

## Changes found while planning P3 (approved 2026-11-29)

- Two zooms: "Weeks" shows 4 weeks by day, "Months" shows 26 weeks by week.
- A start date can never be after the due date: changing one past the other moves the other; sending both the wrong way round is refused. This applies to the calendar and the task panel too.
- Build steps: `docs/superpowers/plans/2026-11-29-projects-timeline.md`.

## Changes found while building P3 (2026-11-29)

- The days stretch to the screen width, so all four weeks fit a laptop; on narrow screens the timeline scrolls sideways.
- A bar too short for two ends (a few days in "Months") can be moved but not resized there.
- On a phone each group also shows 25 tasks, then "Show more".
