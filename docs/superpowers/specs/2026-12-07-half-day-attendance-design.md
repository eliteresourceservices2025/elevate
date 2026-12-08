# Half-day time off in attendance (owner decisions 2026-12-07)

**Why.** A half-day leave day was judged against the full shift, so the person could be marked late or left early, and those minutes fed
payroll's "Late and undertime minutes" suggestion.

**Decisions (owner).**
- The request says which half is off: first or second. Required for new half days (HR filing too).
- The split is half the paid hours, with no break expected. 9:00 to 6:00 with a 1 hour break: work 9:00 to 1:00, or 2:00 to 6:00.
- The working half is the shift for everything: marks, grace, auto-stop, clock-in, break allowance, scheduled hours, extra hours.
- Half days with no half recorded (made before this): no late or left early when at least half the scheduled hours were worked; less than
  half records the shortfall as left early. The clock is unchanged for them.

**Approaches.** (1) Trim the shift where shifts are built (`shiftsOn`), fed by approved half days attached to the effective schedules:
every rule reads it, so clock and timesheet agree. Chosen. (2) Write one-day schedule changes on approval: breaks on night shifts, because
the later half starts on the next calendar day. (3) Adjust only the late and left early numbers: the clock would not follow.

**Edges.** A night shift whose later half starts after midnight stays on the shift's own day. Approving or cancelling a half day for a day
that has started rebuilds that person's days and re-checks auto-stop, which never stamps a stop earlier than the approval.

**Not covered.** People with hours per day and no fixed shift (they have no late or left early marks). A half-day person who never clocks
in at all is still not marked absent, as before.
