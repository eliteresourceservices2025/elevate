import { describe, expect, it } from "vitest";
import { fromZonedTime } from "date-fns-tz";
import { requestLeaveSchema } from "@/modules/timeoff/request-validators";
import { rulesByDay, shiftNow } from "./billing";
import { replayClock, type ClockEventLite } from "./clock";
import { dailyBreakAllowance, stopLimit } from "./day-limits";
import { shiftsForWork, shiftsOn, withHalfDays, workDayOf, type HalfDayOff, type ScheduleLite } from "./schedule";

// Half-day time off in attendance (design 2026-12-07): the half being worked is the shift. Shift 9:00-18:00 Arizona with a 1 hour unpaid
// break (8 paid hours) unless a test says otherwise.

const PHX = "America/Phoenix";
const DATE = "2030-03-04"; // a Monday
const NEXT = "2030-03-05";
const ms = (time: string, date = DATE) => fromZonedTime(`${date}T${time}:00`, PHX).getTime();
const sched: ScheduleLite = { effectiveFrom: "2030-01-01", effectiveTo: null, startTime: "09:00", endTime: "18:00", weekdays: [1, 2, 3, 4, 5], breakMinutes: 60, zone: PHX };
const halved = (off: HalfDayOff, base: ScheduleLite[] = [sched], date = DATE) => withHalfDays(base, new Map([[date, off]]));
const events = (inAt: string, outAt: string): ClockEventLite[] => [
  { type: "clock_in", at: ms(inAt), plannedBreakMinutes: null },
  { type: "clock_out", at: ms(outAt), plannedBreakMinutes: null },
];
const billOn = (off: HalfDayOff, inAt: string, outAt: string, billable = true) =>
  rulesByDay({ rulesFrom: DATE, schedules: halved(off), zone: PHX, windows: [], holidays: new Set(), billable }).bill(DATE, replayClock(events(inAt, outAt)).sessions)!;
const span = (schedules: readonly ScheduleLite[], date = DATE) => shiftsOn(schedules, PHX, date).map((s) => [s.startMs, s.endMs, s.scheduledMinutes]);

describe("the half being worked", () => {
  it("is the first half of the paid hours when the second is off", () => {
    expect(span(halved("second"))).toEqual([[ms("09:00"), ms("13:00"), 240]]);
  });

  it("is the last half of the paid hours when the first is off", () => {
    expect(span(halved("first"))).toEqual([[ms("14:00"), ms("18:00"), 240]]);
  });

  it("only changes the day of the leave", () => {
    expect(span(halved("first"), NEXT)).toEqual([[ms("09:00", NEXT), ms("18:00", NEXT), 480]]);
  });

  it("leaves the shift alone when the half was never chosen", () => {
    expect(span(halved("unknown"))).toEqual([[ms("09:00"), ms("18:00"), 480]]);
  });

  it("keeps whole shifts of a split day and cuts the one the half falls in", () => {
    const base: ScheduleLite[] = [
      { ...sched, startTime: "06:00", endTime: "09:00", breakMinutes: 0 },
      { ...sched, startTime: "12:00", endTime: "17:00", breakMinutes: 0 },
    ];
    expect(span(halved("second", base))).toEqual([
      [ms("06:00"), ms("09:00"), 180],
      [ms("12:00"), ms("13:00"), 60],
    ]);
    expect(span(halved("first", base))).toEqual([[ms("13:00"), ms("17:00"), 240]]);
  });

  it("halves a client allotment along with the shift it cuts", () => {
    expect(shiftsOn(halved("second", [{ ...sched, allottedMinutesPerDay: 360 }]), PHX, DATE)[0].schedule.allottedMinutesPerDay).toBe(180);
  });

  it("allows the company default break, as on any shift with no scheduled break", () => {
    expect(dailyBreakAllowance({ shifts: shiftsOn(halved("second"), PHX, DATE), defaultBreakMinutes: 60 })).toBe(60);
  });
});

describe("late and left early on a half day", () => {
  it("records neither when the person works the first half", () => {
    expect(billOn("second", "09:00", "13:00")).toMatchObject({ lateMinutes: 0, earlyLeaveMinutes: 0, workedMinutes: 240 });
  });

  it("records neither when the person works the second half, and does not count the wait before it", () => {
    const r = billOn("first", "13:30", "18:00");
    expect(r).toMatchObject({ lateMinutes: 0, earlyLeaveMinutes: 0, workedMinutes: 240, billableIn: ms("14:00"), billableOut: ms("18:00") });
  });

  it("still records being late for, or leaving, the half that is worked", () => {
    expect(billOn("first", "14:20", "18:00").lateMinutes).toBe(20);
    expect(billOn("second", "09:00", "12:30").earlyLeaveMinutes).toBe(30);
  });

  it("keeps the 5 minute grace, moving the finish of the half", () => {
    expect(billOn("second", "09:04", "13:04")).toMatchObject({ lateMinutes: 0, earlyLeaveMinutes: 0, graceMinutes: 4, workedMinutes: 240 });
  });

  it("judges the Jibble clock by the half too", () => {
    expect(billOn("first", "14:00", "18:00", false)).toMatchObject({ lateMinutes: 0, earlyLeaveMinutes: 0 });
  });
});

describe("a half day with no half chosen (requested before this)", () => {
  it("records neither when at least half the hours were worked, whichever half", () => {
    expect(billOn("unknown", "09:00", "13:00")).toMatchObject({ lateMinutes: 0, earlyLeaveMinutes: 0 });
    expect(billOn("unknown", "14:00", "18:00")).toMatchObject({ lateMinutes: 0, earlyLeaveMinutes: 0 });
  });

  it("records the shortfall from half the hours as left early", () => {
    expect(billOn("unknown", "09:00", "12:00")).toMatchObject({ lateMinutes: 0, earlyLeaveMinutes: 60 });
  });
});

describe("the clock on a half day", () => {
  const limit = (off: HalfDayOff, now: string) =>
    stopLimit({ nowMs: ms(now), hasSchedule: true, shifts: shiftsForWork(halved(off), PHX, ms(now)).shifts, clientId: null, workedMsByClient: new Map(), workedMsToday: 0, dailyCapMinutes: null, companyDefaultCapMinutes: 480, approvedWindows: [] });

  it("stops at the end of the working half", () => {
    expect(limit("second", "10:00")).toMatchObject({ limitMs: ms("13:00"), overrunMs: 0 });
  });

  it("has no hours left after the working half", () => {
    expect(limit("second", "14:00").limitMs).toBe(ms("14:00"));
  });

  it("shows the half's finish in the header", () => {
    const now = ms("14:30");
    expect(shiftNow({ sessions: replayClock([{ type: "clock_in", at: ms("14:00"), plannedBreakMinutes: null }]).sessions, shifts: shiftsOn(halved("first"), PHX, DATE), nowMs: now })).toMatchObject({ startMs: ms("14:00"), finishMs: ms("18:00"), lateMinutes: 0 });
  });
});

describe("a night shift whose later half starts after midnight", () => {
  // 22:00-06:00 with no break; with the first half off the person works 02:00-06:00 on the next calendar day.
  const night = halved("first", [{ ...sched, startTime: "22:00", endTime: "06:00", breakMinutes: 0 }]);

  it("counts a session that began a few minutes before the half (its breaks use up the allowance)", () => {
    expect(shiftsForWork(night, PHX, ms("03:00", NEXT)).startMs).toBeLessThanOrEqual(ms("01:50", NEXT));
  });

  it("stays on the day the shift belongs to", () => {
    expect(span(night)).toEqual([[ms("02:00", NEXT), ms("06:00", NEXT), 240]]);
    for (const time of ["01:50", "02:00", "05:00"]) {
      expect(workDayOf(night, PHX, ms(time, NEXT))).toBe(DATE);
      expect(shiftsForWork(night, PHX, ms(time, NEXT)).shifts[0]?.startMs).toBe(ms("02:00", NEXT));
    }
  });
});

describe("asking for a half day", () => {
  const base = { leaveTypeId: "00000000-0000-4000-8000-000000000000", startDate: DATE, endDate: DATE };

  it("needs to say which half is off", () => {
    const r = requestLeaveSchema.safeParse({ ...base, halfDay: true });
    expect(r.error?.issues[0]?.message).toBe("Choose which half of the day you are taking off.");
    expect(requestLeaveSchema.safeParse({ ...base, halfDay: true, halfDayOff: "second" }).data?.halfDayOff).toBe("second");
    expect(requestLeaveSchema.safeParse({ ...base, halfDay: true, halfDayOff: "middle" }).success).toBe(false);
  });

  it("ignores a half on a whole-day request", () => {
    expect(requestLeaveSchema.safeParse({ ...base, halfDayOff: "first" }).data?.halfDayOff).toBeUndefined();
  });
});
