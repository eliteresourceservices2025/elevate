import { describe, expect, it } from "vitest";
import { fromZonedTime } from "date-fns-tz";
import { breakOverMinutes, dayBilling, graceSlides, rulesByDay, shiftNow, type DayBillingInput } from "./billing";
import { buildDays, replayClock, type ClockEventLite } from "./clock";
import { shiftsForWork, shiftsOn, workDayOf, type ScheduleLite } from "./schedule";

// Clock grace and billable timesheets (design 2026-12-07). Shift 9:00-17:00 Arizona with a 30 minute unpaid break (7h 30m scheduled)
// unless a test says otherwise.

const PHX = "America/Phoenix";
const MNL = "Asia/Manila";
const MIN = 60_000;
const DATE = "2030-03-04"; // a Monday
const ms = (time: string, date = DATE) => fromZonedTime(`${date}T${time.length === 5 ? `${time}:00` : time}`, PHX).getTime();
const sched: ScheduleLite = { effectiveFrom: "2030-01-01", effectiveTo: null, startTime: "09:00", endTime: "17:00", weekdays: [1, 2, 3, 4, 5], breakMinutes: 30, zone: PHX };

const ev = (type: ClockEventLite["type"], time: string, planned: number | null = null, date = DATE): ClockEventLite => ({ type, at: ms(time, date), plannedBreakMinutes: planned });
const day = (inAt: string, outAt: string, breaks: [string, string, number?][] = []) => [
  ev("clock_in", inAt),
  ...breaks.flatMap(([from, to, planned = 30]) => [ev("break_start", from, planned), ev("break_end", to)]),
  ev("clock_out", outAt),
];
const bill = (events: ClockEventLite[], over: Partial<DayBillingInput> = {}) =>
  dayBilling({ sessions: replayClock(events).sessions, shifts: shiftsOn([sched], PHX, DATE), windows: [], billable: true, ...over });
const times = (r: ReturnType<typeof dayBilling>) => [r.billableIn, r.billableOut];

describe("early clock-in", () => {
  it("counts nothing before the shift starts and reads 9:00 to 5:00", () => {
    const r = bill(day("08:50", "17:00", [["12:00", "12:30"]]));
    expect(times(r)).toEqual([ms("09:00"), ms("17:00")]);
    expect(r).toMatchObject({ workedMinutes: 450, breakMinutes: 30, lateMinutes: 0, earlyLeaveMinutes: 0, graceMinutes: 0 });
  });

  it("counts early time that approved extra hours cover", () => {
    const r = bill(day("08:00", "17:00", [["12:00", "12:30"]]), { windows: [{ startMs: ms("08:00"), endMs: ms("09:00") }] });
    expect(r.billableIn).toBe(ms("08:00"));
    expect(r.workedMinutes).toBe(510);
  });

  it("counts nothing when the person clocked in and out entirely before the shift", () => {
    const r = bill(day("08:00", "08:30"));
    expect(r).toMatchObject({ workedMinutes: 0, billableIn: null, billableOut: null });
  });

  it("judges the arrival on the real in-shift start when they left before the shift and came back late", () => {
    const r = bill([...day("08:00", "08:30"), ...day("09:20", "17:00")]);
    expect(r.lateMinutes).toBe(20);
    expect(r.billableIn).toBe(ms("09:20"));
  });
});

describe("late grace and slide", () => {
  it("is on time at 9:05:59 and moves the finish by 5 minutes", () => {
    const r = bill(day("09:05:59", "17:05", [["12:00", "12:30"]]));
    expect(r).toMatchObject({ lateMinutes: 0, graceMinutes: 5, earlyLeaveMinutes: 0, workedMinutes: 450 });
    expect(times(r)).toEqual([ms("09:00"), ms("17:00")]);
  });

  it("is late by 6 at 9:06 with no slide", () => {
    const r = bill(day("09:06", "17:00", [["12:00", "12:30"]]));
    expect(r).toMatchObject({ lateMinutes: 6, graceMinutes: 0, earlyLeaveMinutes: 0, workedMinutes: 444 });
    expect(times(r)).toEqual([ms("09:06"), ms("17:00")]);
  });

  it("records the minutes left early against the moved finish", () => {
    const r = bill(day("09:04", "17:00", [["12:00", "12:30"]]));
    expect(r.earlyLeaveMinutes).toBe(4);
    expect(times(r)).toEqual([ms("09:00"), ms("16:56")]);
    expect(r.workedMinutes).toBe(446);
  });

  it("has no grace for leaving early: 4:59 is one minute", () => {
    expect(bill(day("09:00", "16:59:30", [["12:00", "12:30"]])).earlyLeaveMinutes).toBe(1);
  });

  it("ignores seconds: in 9:00:45 and out 5:00:00 is a full day", () => {
    expect(bill(day("09:00:45", "17:00", [["12:00", "12:30"]]))).toMatchObject({ workedMinutes: 450, lateMinutes: 0, earlyLeaveMinutes: 0 });
  });
});

describe("breaks", () => {
  it("forgives up to 5 minutes over and moves the finish by them", () => {
    const r = bill(day("09:00", "17:04", [["12:00", "12:34"]]));
    expect(r).toMatchObject({ overbreakMinutes: 0, graceMinutes: 4, earlyLeaveMinutes: 0, workedMinutes: 450, breakMinutes: 30 });
    expect(r.billableOut).toBe(ms("17:00"));
  });

  it("records all the minutes once the break is more than 5 over, with no slide", () => {
    const r = bill(day("09:00", "17:00", [["12:00", "12:36"]]));
    expect(r).toMatchObject({ overbreakMinutes: 6, graceMinutes: 0, workedMinutes: 444, breakMinutes: 36 });
  });

  it("adds a late start and a break overrun into one slide", () => {
    const r = bill(day("09:04", "17:08", [["12:00", "12:34"]]));
    expect(r).toMatchObject({ graceMinutes: 8, workedMinutes: 450, earlyLeaveMinutes: 0 });
    expect(times(r)).toEqual([ms("09:00"), ms("17:00")]);
  });

  it("reads the scheduled hours when the break was shorter than scheduled", () => {
    const r = bill(day("09:00", "17:00", [["12:00", "12:20"]]));
    expect(r).toMatchObject({ workedMinutes: 450, breakMinutes: 30 });
    expect(r.billableOut).toBe(ms("17:00"));
  });

  it("breakOverMinutes counts whole minutes past the chosen length", () => {
    expect(breakOverMinutes({ startAt: ms("12:00:50"), endAt: ms("12:36:10"), plannedMinutes: 30 }, ms("13:00"))).toBe(6);
    expect(breakOverMinutes({ startAt: ms("12:00"), endAt: ms("13:00"), plannedMinutes: null }, ms("13:00"))).toBe(0);
  });
});

describe("split days and clients", () => {
  const morning: ScheduleLite = { ...sched, endTime: "12:00", breakMinutes: 0, clientId: "A" };
  const afternoon: ScheduleLite = { ...sched, startTime: "13:00", endTime: "17:00", breakMinutes: 0, clientId: "B" };
  const shifts = shiftsOn([morning, afternoon], PHX, DATE);

  it("gives each shift its own grace and moved finish", () => {
    const r = bill([...day("09:02", "12:02"), ...day("12:50", "17:00")], { shifts });
    expect(r).toMatchObject({ lateMinutes: 0, earlyLeaveMinutes: 0, workedMinutes: 420, graceMinutes: 2 });
    expect([...graceSlides({ sessions: replayClock([...day("09:02", "12:02"), ...day("12:50", "17:00")]).sessions, shifts, nowMs: ms("18:00") }).values()]).toEqual([2 * MIN, 0]);
  });

  it("counts a shift nobody showed up for as left early", () => {
    expect(bill(day("09:00", "12:00"), { shifts }).earlyLeaveMinutes).toBe(240);
  });
});

describe("when the billable rules do not apply", () => {
  it("keeps raw hours for the Jibble clock but uses the new graces for flags", () => {
    const events = day("08:50", "16:59");
    const r = bill(events, { billable: false });
    expect(r).toMatchObject({ workedMinutes: 489, graceMinutes: 0, lateMinutes: 0, earlyLeaveMinutes: 1 });
    expect(times(r)).toEqual([ms("08:50"), ms("16:59")]);
  });

  it("counts everything on a day with no shift", () => {
    expect(bill(day("08:00", "10:00"), { shifts: [] })).toMatchObject({ workedMinutes: 120, lateMinutes: 0, earlyLeaveMinutes: 0 });
  });
});

describe("the work day of a clock-in", () => {
  // 9:00 AM in Arizona is midnight in Manila: a person whose own zone is Manila starts at 00:00.
  const nightShift = () => shiftsOn([sched], MNL, "2030-03-05");

  it("belongs to the shift that starts just after midnight", () => {
    const start = nightShift()[0].startMs;
    expect(workDayOf([sched], MNL, start - 10 * MIN)).toBe("2030-03-05");
    expect(shiftsForWork([sched], MNL, start - 10 * MIN).shifts).toEqual(nightShift());
  });

  it("stays on the calendar day when the next shift is more than 4 hours away", () => {
    expect(workDayOf([sched], MNL, nightShift()[0].startMs - 5 * 60 * MIN)).toBe("2030-03-04");
  });

  it("belongs to yesterday while yesterday's shift is still running", () => {
    expect(workDayOf([{ ...sched, startTime: "22:00", endTime: "06:00" }], PHX, ms("01:00", "2030-03-05"))).toBe("2030-03-04");
  });
});

describe("buildDays with the rules", () => {
  const rules = (from: string) => rulesByDay({ rulesFrom: from, schedules: [sched], zone: PHX, windows: [], holidays: new Set(), billable: true });

  it("applies the billable numbers from the start date and leaves earlier days alone", () => {
    const events = day("08:50", "17:00", [["12:00", "12:30"]]);
    const [on] = buildDays(events, PHX, undefined, rules(DATE));
    expect(on.workedMinutes).toBe(450);
    expect(on.billing?.actualWorkedMinutes).toBe(460);
    expect(on.firstIn).toBe(ms("08:50"));
    const [off] = buildDays(events, PHX, undefined, rules("2030-03-05"));
    expect(off.workedMinutes).toBe(460);
    expect(off.billing).toBeUndefined();
  });

  it("splits the billable minutes between clients without the early time", () => {
    const events: ClockEventLite[] = [{ type: "clock_in", at: ms("08:00"), clientId: "A" }, { type: "switch_client", at: ms("13:00"), clientId: "B" }, ev("clock_out", "17:00")];
    const [d] = buildDays(events, PHX, undefined, rules(DATE));
    expect(d.workedMinutes).toBe(450);
    expect(d.clients.map((c) => c.clientId)).toEqual(["A", "B"]);
    expect(d.clients.reduce((n, c) => n + c.workedMinutes, 0)).toBe(450);
    expect(d.clients[0].workedMinutes).toBeLessThan(d.clients[1].workedMinutes + 1);
  });
});

describe("the shift on screen while working", () => {
  const at = (events: ClockEventLite[], now: string, shifts = shiftsOn([sched], PHX, DATE)) => shiftNow({ sessions: replayClock(events).sessions, shifts, nowMs: ms(now) });

  it("counts from the shift start for an early clock-in", () => {
    expect(at([ev("clock_in", "08:50")], "08:55")).toMatchObject({ startMs: ms("09:00"), finishMs: ms("17:00"), countFromMs: ms("09:00"), readsFromMs: ms("09:00"), clickedInMs: ms("08:50"), lateMinutes: 0, slideMinutes: 0 });
  });

  it("reads 9:00, counts from the click and moves the finish for a start within grace", () => {
    expect(at([ev("clock_in", "09:04:30")], "11:00")).toMatchObject({ readsFromMs: ms("09:00"), countFromMs: ms("09:04"), finishMs: ms("17:04"), slideMinutes: 4, lateMinutes: 0 });
  });

  it("reads the real start past the grace and keeps the finish", () => {
    expect(at([ev("clock_in", "09:20")], "11:00")).toMatchObject({ readsFromMs: ms("09:20"), finishMs: ms("17:00"), lateMinutes: 20, slideMinutes: 0 });
  });

  it("has nothing to count from before clocking in", () => {
    expect(at([], "08:00")).toMatchObject({ countFromMs: null, readsFromMs: null, clickedInMs: null, finishMs: ms("17:00") });
  });

  it("is null on a day with no shift", () => {
    expect(at([ev("clock_in", "09:00")], "10:00", [])).toBeNull();
  });

  it("moves on to the second shift of a split day", () => {
    const split = shiftsOn([{ ...sched, endTime: "12:00", breakMinutes: 0 }, { ...sched, startTime: "13:00", breakMinutes: 0 }], PHX, DATE);
    expect(at([...day("09:00", "12:00"), ev("clock_in", "13:02")], "14:00", split)).toMatchObject({ startMs: ms("13:00"), finishMs: ms("17:02") });
  });
});

describe("what each session reads", () => {
  it("reads the scheduled times for the one session of a day", () => {
    const r = bill(day("09:04", "17:04", [["12:00", "12:30"]]));
    expect(r.sessions).toEqual([{ startAt: ms("09:04"), billableIn: ms("09:00"), billableOut: ms("17:00"), workedMinutes: 450 }]);
  });

  it("gives each shift of a split day its own scheduled start and finish", () => {
    const shifts = shiftsOn([{ ...sched, endTime: "12:00", breakMinutes: 0 }, { ...sched, startTime: "13:00", breakMinutes: 0 }], PHX, DATE);
    const r = bill([...day("09:03", "12:03"), ...day("13:02", "17:02")], { shifts });
    expect(r.sessions.map((s) => [s.billableIn, s.billableOut])).toEqual([[ms("09:00"), ms("12:00")], [ms("13:00"), ms("17:00")]]);
    expect([r.billableIn, r.billableOut]).toEqual([ms("09:00"), ms("17:00")]);
  });

  it("keeps the break between two sessions of one shift as clocked", () => {
    const r = bill([...day("09:02", "12:00"), ...day("12:30", "17:02")]);
    expect(r.sessions.map((s) => [s.billableIn, s.billableOut])).toEqual([[ms("09:00"), ms("12:00")], [ms("12:30"), ms("17:00")]]);
  });

  it("counts nothing for a session entirely before the shift", () => {
    expect(bill(day("08:00", "08:30")).sessions).toEqual([{ startAt: ms("08:00"), billableIn: null, billableOut: null, workedMinutes: 0 }]);
  });
});

describe("a day still clocked in, as the rebuild sees it", () => {
  it("still records a late arrival", () => {
    expect(bill([ev("clock_in", "09:20")]).lateMinutes).toBe(20);
  });

  it("still records a finished break that ran over", () => {
    expect(bill([ev("clock_in", "09:00"), ev("break_start", "12:00", 30), ev("break_end", "12:40")]).overbreakMinutes).toBe(10);
  });

  it("does not call it leaving early", () => {
    expect(bill([ev("clock_in", "09:00")]).earlyLeaveMinutes).toBe(0);
  });
});
