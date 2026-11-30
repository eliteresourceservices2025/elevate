# Projects (boards)

> Notes for `apps/elevate/src/modules/projects/`, `/projects`, `/tasks` and the task panel on `/support-desk`. Read before changing them. Design: `docs/superpowers/specs/2026-11-27-projects-and-support-design.md`.

## What it is
Boards for internal staff (columns, cards, list, calendar and timeline views, My tasks, board templates), with support tickets turned into tasks (owner approval 2026-11-28). Staff roles: Super Admin, HR Admin, Team Lead, Recruiter, Executive. Contractors/VAs never run boards; they can be assigned to a card. Tables are `ops.boards`, `board_*`, `cards`, `card_*`.

## Hard rules
- **Two gates in `service.ts`; every read and write goes through one.** `boardAccess` (a membership row AND the account is active staff now) and `cardAccess` (membership, or being the card's assignee). A person who has a membership row but stopped being staff gets neither, not even the card-only view.
- **Assignee-only view** (`AssigneeCard`): title, dates, priority, done or not, checklist, every comment (older ones too). Never the board name, description, labels, files or history. It is its own type; do not add board fields to it. An assignee loses an archived card or board entirely.
- Staff must be board members to be assigned. Removing a member also removes their assignments and watches on that board.
- **The person who sent a ticket cannot be assigned to its task** and learns nothing about it. A staff sender is covered too: the task cannot go on a board they are on, and they cannot be added to, join or take over a board that holds one (archived tasks count). The link lives on the card (`cards.ticket_id`) only; the Support desk's tables are never written, and nothing is copied from the ticket. One live task per ticket (unique index).
- Card titles, board and column and label names and board descriptions are plain text. Card descriptions, checklist items, comments and comment edits are encrypted (`card:<id>:description`, `card_item:<id>`, `card_comment:<id>`, `card_comment_rev:<commentId>:<revisionId>`).
- Notifications say what happened, never which card. Audit rows hold ids and slugs, never names, titles, text or file names. No email.
- Nothing is deleted, with one exception (owner decision 2026-11-28): removing a card file destroys the stored file, in the same transaction, so a storage failure leaves it in place to try again. The row stays, marked removed (its file name included). Boards, columns, labels and cards are archived; comments, checklist items and files are marked removed (database triggers). Only an upload never finished is deleted.
- An archived board or card refuses every write. Exceptions: restoring, removing a member and joining (reading an old board).
- Opening a card is audited once per person per card in 10 minutes (`projects.card_view`), so an open card reloading itself adds nothing.
- The assignee's comments carry names only: no account ids inside mentions, and "Staff member" in place of an email address.
- Only an active account that holds a role can be assigned.
- A start date is never after the due date (`orderedDates`, applied in `updateCard`, so the calendar, timeline and panel all follow it): changing one past the other moves the other; both sent the wrong way round is refused. A pair saved reversed before this is drawn as its due day and marked "Check dates", never rewritten by itself.
- No client or patient information: every free-text form says so.
- **A template is read by everyone who can make a board**, though the board it came from was private. So only a member of that board with `projects.manage_templates` can save it, the screen lists what will be saved first, and `contentFromBoard` copies only columns, labels and tasks (title, column, labels, priority, checklist, due offset). Never descriptions, comments, files, people, history, archived or removed things, or any task made from a ticket.
- Template contents are encrypted (`board_template:<id>`) and written once (database trigger); templates are archived, never deleted.

## Who may do what
| Member role | May |
|---|---|
| Owner | everything below, plus members, name and description, archive, transfer, removing any comment |
| Editor | cards, checklist, comments, files, columns, labels |
| Viewer | read only, files included (they may switch their own watching) |

Any member may leave a board (Board settings > Leave this board); the last owner cannot. Watching cannot be changed on an archived card or board.

`projects.create_board` (also: use a template), `projects.manage_templates` (HR Admin and Super Admin: save, rename, archive, restore), `projects.use` (staff), `projects.manage_all` (HR Admin and Super Admin: list every board by name and members, join with an audit row and a notice to the owners, archive, restore, transfer) and `projects.my_tasks` (everyone, own). A role only opens the door; membership is checked in the service.

## Files
`rules.ts` (pure: ranks, who may, due groups, limits), `service.ts` (gates and shared steps), `notices.ts`, `board-actions.ts` / `board-queries.ts`, `card-actions.ts` / `card-queries.ts`, `comment-actions.ts`, `file-actions.ts` with `file-rules.ts` and `send-file.ts` (browser upload), `ticket-link.ts` / `ticket-link-actions.ts`, `jobs.ts`, `validators.ts`, `calendar.ts`, `timeline.ts`, `templates.ts`, `builtin-templates.ts`, `template-actions.ts` / `template-queries.ts`.

## Calendar
`/projects/<id>?view=calendar&month=yyyy-MM`. A month of plain days (never turned into instants), Sunday first; "today" is the viewer's. Dragging (mouse or finger) or "Change date" (the keyboard way) calls `updateCard({ dueDate })`: there is no separate write path. The start date is left alone unless the due date moves before it. The calendar is `aria-busy` and refuses a new drag while a change saves. A phone shows a list of days. `calendar.ts`, `getCalendar`, `components/calendar-*.tsx`, `change-date.tsx`.

## Timeline
`/projects/<id>?view=timeline&zoom=weeks|months&from=yyyy-MM-dd&group=column|assignee`. 4 weeks or 26 weeks from a Sunday. Days stretch to the width there is (bars are placed in percent; a drag measures a day as it is drawn). Drag the middle to move both dates, an end to change one; "Change dates" is the keyboard way and sends only what changed. The drag context does not auto-scroll. No dependency lines. A phone shows a list by group. `timeline.ts`, `getTimeline`, `components/timeline-*.tsx`, `change-dates.tsx`.

## Templates
Four built-in ones are code (`builtin-templates.ts`) and cannot be edited. Saved ones are `ops.board_templates`, made from a board (`template-actions.ts`); to change the tasks, save again and archive the old one. Due dates are calendar days from one key date (weekends included). `createBoard({ template })` fills the board in bulk in its own transaction; nobody is assigned or notified; the board does not remember its template (the audit row does). A done column's tasks start in the first open column. 50 saved templates at most; a stored one that cannot be read is left out of New board and marked on `/settings/board-templates`.

## Order
A card's place is a `rank`: a base-36 fraction compared as text (the columns use the "C" collation, set in the guards migration). `rankBetween` returns null when two neighbours share a rank, and the mover renumbers the column with `evenRanks`. Every write locks the board row first, so moves on one board happen one at a time.

## Live updates
No Supabase Realtime (the Realtime exception is for Messages only). `boards.version` goes up with every change; an open board polls `pollBoard` on focus and every 20 seconds and reloads its data only when it changed. Typed text survives a reload.

## Files on cards
Private bucket `project-files` (`pnpm storage:setup`). PDF, JPG, PNG, WEBP, DOC, DOCX judged by bytes, 10 MB, 20 per card, 6 unfinished uploads per person, 60-second audited links. Removing a file destroys the stored object. An upload is read and checked without holding the board's lock.

## Jobs
No new jobs. `acknowledgment-reminders` (daily) also tells assignees once per due date that a task is due tomorrow (company time zone). `evidence-purge` (daily) also deletes uploads unfinished after a day.

## Not built
Mentions added by editing a comment notify nobody. My tasks lists open tasks only.
