# Client pipeline — design (2026-12-04)

## Why
The executives track prospective clients and each VA-staffing request in a Google Sheet (Client, number of VAs, Status, Start Date,
VA Hired, Notes). They want one place in ELEVATE, history and accountability (who moved what, when), follow-ups that are not missed,
and simple reporting.

## Goals / non-goals
- Goals: add, view, edit and archive clients and their deals; dated statuses with history; a hover note on "Waiting for contract";
  placed VAs linked to People and the client linked to `core.clients`; follow-up reminders; a draft recruiting opening from a deal;
  a one-time import of the sheet.
- Non-goals: email to clients, contracts or files, pricing or billing (invoices exist), a sales forecast, any AI.
- Anti-goals: client names on the public careers page; notes in audit rows, notices or logs; patient details anywhere.

## Approaches considered
1. **Extend `core.clients`** with a status. Rejected: that table feeds schedules, the clock and invoices; prospects would leak into pickers.
2. **One flat row per sheet line.** Simple, but a client with several requests repeats its contact details and has no shared history.
3. **Prospect with several deals (chosen by the owner).** Contact details once, each request its own status and history.

Layout: the owner picked option C of three (A table only, B board only, C summary cards + table with a board toggle + a page per client).

## Decisions (owner)
See `docs/modules/client-pipeline.md`, "Decisions made with the owner". Calls made by the builder: one migration (0198) instead of two (0199 later added the client's typed VAs needed, the owner's
choice over a computed total); an opening's title is the role only; sheet rows dated by start date when placed.
