# Clock grace, billable timesheets and the 1-minute early stop

Owner decisions of 2026-12-07.

## Why
- A VA's clock stopped one minute before the shift ended. With "client hours per day" set to the shift minus the break, a break ended a few seconds early used up the allotment before the shift did.
- HR wants people to be able to clock in early without finishing early, timesheets that show billable (scheduled) hours to clients, and a 5-minute grace for clock-in and breaks.

## Rules (ELEVATE clock, a day with a fixed shift; times compared to the whole minute)
| Topic | Rule |
|---|---|
| Early clock-in | No limit. Time before the shift is not counted, unless approved extra or make-up hours cover it. |
| Late grace | 5 minutes, one company rule: 9:05 is on time, 9:06 is late by 6. |
| Slide | A start within grace moves the finish by the same minutes (in 9:04, stops 5:04, reads 9:00 to 5:00). So does each break overrun of 5 minutes or less. |
| Overbreak | More than 5 minutes over: all the extra minutes are recorded, no slide, added to payroll's "Late and undertime minutes" suggestion. |
| Left early | No grace, measured against the moved finish. The clock asks before it. |
| Short break | The clock runs to the shift end; the timesheet reads the scheduled hours; unused break is not extra. |
| Timesheets | Billable times everywhere; the recorded clicks open from "Actual". Clock events are never edited. |
| Jibble clock | No billable counting or slide; only the graces apply to the flags. |
| Start | The day migration 0201 runs (`time.hours_settings.time_rules_from`). Earlier days keep the old calculation. |

Unchanged: rest days, holidays and people with hours per day but no fixed shift.

## How
- `modules/attendance/billing.ts` is the only place the rules live (pure). `attendance_days.worked_minutes`, `break_minutes`, `first_in`, `last_out` hold billable values for new-rule days; `actual_*` and `grace_minutes` sit beside them.
- A clock-in up to 4 hours before a shift that starts after midnight in the person's zone belongs to that shift's day (`workDayOf`).
- The client allotment stops the clock only when it is smaller than the day's scheduled minutes.

## Not in this change
- The Windows Tracker App still shows raw elapsed time.
- Half-day leave days are still judged against the full shift.
