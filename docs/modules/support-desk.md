# Support desk

> Notes for `apps/elevate/src/modules/support/`, `/support`, `/support-desk` and `/settings/support`. Read before changing them. Design: `docs/superpowers/specs/2026-11-27-projects-and-support-design.md`.

## What it is
One desk for everything a VA reports (owner decision 2026-11-27). It replaced Contact support and the technical issue reports.

- Categories: `hours` ("My hours"), `tracker_app` ("Time tracker app"), `device`, `internet_power`, `sign_in`, `other`.
- Route: `hours` and `internet_power` go to the person's lead (`timeChainUserIds`, so the attendance lead counts); the rest go to support agents. HR and Super Admin can take over either.
- A screenshot is required except for sign-in and other. "Day affected" is asked for hours and outages (31 days back at most).
- Priority: high for outages and sign-in, else normal; only handlers change it. First-reply targets in calendar hours (defaults 1, 4, 24, 72).
- Status: `new`, `open`, `waiting_on_requester`, `resolved`, `closed`. Resolved closes after 7 days. A reply from the requester reopens a resolved ticket; closed takes no replies.

## Hard rules
- Subject, description and replies are encrypted. Notifications, audit rows and logs carry ids and labels only. No ticket text by email.
- An internal note never reaches the requester: their query does not read it, they are not notified, and it is not a first reply.
- Nobody handles their own ticket.
- Only a handler links a time correction, and not on a closed ticket. **Waiting on requester** needs a reply sent first.
- Old `/support?id=` notification links lead to the carried-over ticket (`oldRequestDestination`).
- A ticket never changes hours. It can link a time correction, which keeps its own approval.
- What the person sent cannot be changed and nothing is deleted (database triggers). Messages and history are append-only.
- Times are shown in Arizona and Manila to everyone (`DualZoneTime`).
- No client or patient information: every free-text form says so.

## Permissions
`support.create` (own, everyone), `support.handle` (lead-routed: HR, Super Admin, team for Team Lead), `support.handle_desk` (HR, Super Admin, plus the `core.users.is_support_agent` flag), `support.manage_settings` (HR, Super Admin), `support.designate_agent` (Super Admin). Reading a ticket follows from being its requester or a handler (`standingOn` in `ticket-service.ts`). A ticket that does not exist reads the same as one you may not see.

## Files
`ticket-actions.ts` and `settings-actions.ts` (server actions), `ticket-queries.ts` and `settings-queries.ts`, `ticket-service.ts` (who may do what, audiences, encryption contexts), `rules.ts` (pure), `jobs.ts`.

## Screenshots
Private bucket `support-files` (JPEG or PNG, 5 MB, three per ticket), checked by their bytes, opened by 60-second links that are audited, deleted 90 days after close. An upload not yet on a ticket counts against the person (six at most, for a day), so the form checks itself before uploading and reuses uploads on a retry (`components/send-ticket.ts`); the daily clean-up deletes the row (only while still unattached) before the file. Screenshots carried over from the old reports stay in `employee-docs`.

## Jobs
`support-sweep` every 30 minutes (overdue notice once, auto-close). `evidence-purge` daily also deletes ticket screenshots.

## The old inboxes
`ops.support_requests` and `time.tech_issue_reports` are kept, read by nothing but `carry-over.ts` and the screenshot purge. `pnpm support:carry-over` (preview) then `-- --apply` copies the open items once. Old closed items are not shown on any screen. The old message threads for those two kinds were copied into tickets; `src/modules/reports` still serves corrections, extra hours, make-up hours and time off.

## Not built
Linking an extra hours request, export. A project task can be made from a ticket (see `docs/modules/projects.md`).
