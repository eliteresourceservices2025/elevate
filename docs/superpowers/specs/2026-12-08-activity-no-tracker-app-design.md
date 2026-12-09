# Activity: show who is clocked in without the tracker app

Approved by the owner on 2026-12-08.

## Why

The Live tab listed only people with a connected computer, so someone who clocked in on the web without the app was invisible there, and the offline alert skips them too. Nobody noticed.

## What

A new Live state, **No tracker app**: clocked in now (working or on a break), no connected computer, on the ELEVATE clock.

- Shown only while a monitoring policy is published. Same scope as the rest of the floor (a lead: their time chain; HR and Super Admin: everyone).
- People on the Jibble clock are left out (ELEVATE does not let them connect the app). A Jibble-clock person who already has a connected computer is listed as before.
- The floor now covers everyone not separated, like Team attendance (it listed only "active" people, so someone on probation or onboarding was missing even with the app). Found while building.
- It has its own count and filter, counts as "needs attention", and sorts right after "Tracker offline".
- Card: "Clocked in for X" (from the latest clock in) or "On break for X"; "Nothing recorded" when nothing was recorded today.
- A filtered view with nobody in it says so, instead of "Nobody has the app yet".

## Not doing

No notifications, no new data collected, no change to the clock, hours or flags.

## Approaches considered

A new state on the Live tab (chosen); a separate list under the cards (easy to miss, no filter); a list on the Devices tab (leads cannot see it).

## Plan

1. Failing tests: `tests/integration/activity-floor.test.ts` (who appears), `components/floor-grid.test.ts` (count, order, card text, attention, empty view).
2. `queries.ts`: `FloorState` gains `no_app`; `FloorRow` gains `onBreak` and `recordedToday`; `listFloor` also selects clocked-in ELEVATE-clock people without a device when the policy is published.
3. `labels.ts`, `floor-grid.tsx` (`needsAttention`, `FloorGrid filtered`), `activity/page.tsx`.
4. Help guide `read-the-activity-pages.md` and `docs/modules/activity-tracker.md`.
