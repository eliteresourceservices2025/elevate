# Client pipeline

Prospective and current clients, and where each VA-staffing deal stands. Replaces the executives' Google Sheet (owner request
2026-12-04). Pages: `/client-pipeline` (summary, table or board), `/client-pipeline/[id]` (one client), `/client-pipeline/import`
(the one-time sheet import). Code: `apps/elevate/src/modules/client-pipeline/`. Migrations `0187_client_pipeline.sql`, `0188_client_prospect_vas_needed.sql`.

## Decisions made with the owner (2026-12-04)

- **Who:** Executive, HR Admin and Super Admin, all scope (`clientpipeline.view`, `.edit`, `.import`). Nobody else sees the page or menu item.
- **Shape:** a **prospect** (the business: name, contact person, address, number, email, website, industry, client time zone, notes)
  has one or more **deals** (a request: role, how many VAs in halves, expected start, next follow-up, status).
  "How many VAs needed" on a client is typed by the executives (optional, whole numbers or halves; owner decision 2026-12-04,
  migration 0188). Each deal keeps its own "VAs for this request"; the client page shows the open deals' total beside the typed number.
- **Statuses:** Initial meeting, Contract sent, Waiting for contract, Contract signed, Interviewing, Placed, No longer interested.
  Any move is allowed (backwards and reopening too); each change is a history row with the day it happened (never in the future).
  The note of a Waiting for contract status shows on hover, focus or tap of the status chip.
- **Placed** asks for the VA or VAs from People and links the client to a real `core.clients` row: an existing one, or a new one
  made from the prospect's name and time zone. **Executives may create the client too, but only from the Placed step** (audited as
  `client.create` with `via: client_pipeline`). Placing never assigns the VA to the client: that stays `people.manage_assignments`.
- **Notes are encrypted** (prospect notes, deal notes, status notes, sheet VA names); contact details are plain business contacts.
- **Follow-ups:** a deal with a follow-up date today or earlier, or waiting for its contract more than 7 days with no date, shows
  "needs follow-up". The daily job reminds whoever set the date (or recorded the waiting status); if they lost access, every editor.
- **Recruiting opening:** from a deal at Contract signed or later, "Create recruiting opening" makes a DRAFT job (Executives too, audited);
  HR or a Recruiter writes the public description and publishes it. The title is the role only: client names are confidential and an
  opening can end up on the public careers page.
- **Import:** CSV or Excel of the sheet, previewed; flagged rows ("3-2", "6-100", unknown status, bad date) are fixed or left out, never
  guessed. "VA Hired" names are kept as an encrypted note, never matched to People. Start Date is the deal's start date; a placed row is
  dated by its start date when that has passed. Undo archives what the batch added.

## Rules

- Prospects are NOT `core.clients` (that table feeds schedules, the clock and invoices). They link to one once there is one.
- Writes to other modules go only through their service functions: `createClientRecord` (people) and `createDraftOpeningFromPipeline`
  (recruiting). `boundaries.test.ts` checks this; recruiting's schema is never imported (the opening FK is hand-written SQL).
- `ops.client_deal_status_history` is append-only (trigger). A deal's `status`/`status_on` are copied from it by a trigger and refused
  if written directly. Placements can only be removed, once. Prospects and deals are archived, never deleted.
- Encryption contexts: `client_prospect:notes:<id>`, `client_deal:role_notes:<id>`, `client_deal_status:note:<id>`,
  `client_deal_placement:note:<id>`, `client_pipeline_import:<batch id>`.
- Audit rows carry ids, status codes, changed field NAMES and counts; never a note, a contact detail or a VA name.
- Notifications name the business and link to its page; never a note.
- Import previews are wiped on apply, discard and after 14 days (`runImportPurge`).

## Jobs

- `client-pipeline-follow-ups`: daily 6:45 AM company time (`runPipelineFollowUps`). One notice per follow-up date
  (`follow_up_notified_for`) and one per waiting status (`stuck_notified_at`, cleared by every status change).

## Screens and access details

- The follow-up date is set on the deal card or from the list's **Follow-up** column (`FollowUpQuick`, open deals only).
- Placed VAs link to their profile only for people with `people.view_profile`; Executives see the name as text. People with
  `people.manage_assignments` (HR, Super Admin) also get **Assign to client**, the person's Employment tab, once the client is in People.
- A recruiting opening links to Recruiting only for people who can open it; Executives see its title and status as text.
- Help guides: `content/help/clients/` (topic "Clients and VA requests"), audience `executive, hr_admin, super_admin`, pinned per role in
  `src/modules/help/content.test.ts`. No pictures yet: add them to `tests/help/shots.ts` on a clean local database.

## Tests

- Unit: `client-pipeline.test.ts` (VA counts, validators, follow-up rule, filters, sheet parsing), `boundaries.test.ts`.
- Authz: `tests/authz/client-pipeline-actions.test.ts` (every action and query, all six roles), matrix rows.
- Integration: `tests/integration/client-pipeline.test.ts` (triggers, encryption, audit, placed and client creation, opening, reminders, import and undo).
- E2E: `e2e/client-pipeline.spec.ts` (Executive: add a client, waiting note on hover, board, place).

## Later (not built)

- A dashboard count widget; reports (win rate, time in each status); a deal owner.
