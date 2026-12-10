import { describe, expect, it } from "vitest";
import { fromZonedTime } from "date-fns-tz";
import { dayBilling, handoverAfter, shiftNow, wholeDayClock } from "./billing";
import { replayClock, type ClockEventLite } from "./clock";
import { stopLimit } from "./day-limits";
import { headerClock, nearHandover, type HeaderClockInput } from "./header-clock";
import { shiftsOn, type ScheduleLite } from "./schedule";

// Two clients, one person, one day (reported 2026-12-10): the clock stopped after 2 hours (the first client's schedule was in Eastern time) and
// the timer later dropped to 0 when the second client's shift began.

const PHX = "America/Phoenix";
const MIN = 60_000;
const DATE = "2030-03-04"; // a Monday
const ms = (time: string) => fromZonedTime(`${DATE}T${time.length === 5 ? `${time}:00` : time}`, PHX).getTime();
const entry = (startTime: string, endTime: string, clientId: string, zone = PHX): ScheduleLite => ({ effectiveFrom: "2030-01-01", effectiveTo: null, startTime, endTime, weekdays: [1, 2, 3, 4, 5], breakMinutes: 0, zone, clientId });
const ev = (type: ClockEventLite["type"], time: string, planned: number | null = null): ClockEventLite => ({ type, at: ms(time), plannedBreakMinutes: planned });

const backToBack = shiftsOn([entry("09:00", "13:00", "a"), entry("13:00", "17:00", "b")], PHX, DATE);
const split = shiftsOn([entry("07:00", "11:00", "a"), entry("13:00", "17:00", "b")], PHX, DATE);

/** What the header (and the Tracker App) shows at a moment. */
function screen(events: ClockEventLite[], now: string, shifts = backToBack) {
  const { sessions, state } = replayClock(events);
  const whole = wholeDayClock({ sessions, shifts, windows: [], nowMs: ms(now) });
  const open = sessions.find((s) => s.endAt === null);
  const brk = open?.breaks.find((b) => b.endAt === null);
  const input: HeaderClockInput = {
    state,
    sessionStartMs: whole.sessionStartMs,
    breakDoneMs: open ? open.breaks.filter((b) => b.endAt !== null).reduce((n, b) => n + (b.endAt! - b.startAt), 0) : 0,
    breakStartMs: brk?.startAt ?? null,
    breakPlannedMinutes: brk?.plannedMinutes ?? null,
    breakGrace: true,
    shift: whole.shift,
    extraWindows: [],
  };
  const clock = headerClock(input, ms(now));
  return { minutes: Math.round(clock.workedMs / MIN), label: clock.label, finish: whole.shift?.finishMs };
}

describe("the timer covers the whole day", () => {
  const reported = [ev("clock_in", "09:00"), ev("clock_out", "11:00"), ev("clock_in", "11:04")];

  it("shows the whole day once the second shift starts, not only that shift (the reported screen: 2:22 at 1:22 PM)", () => {
    expect(screen(reported, "13:22", split)).toMatchObject({ minutes: 142, label: "Working" });
  });

  it("holds the earlier hours while waiting for the next shift", () => {
    expect(screen(reported, "12:00", split)).toMatchObject({ minutes: 120, label: "Starts" });
  });

  it("keeps counting across a back-to-back boundary in one session, taking each break off once", () => {
    const events = [ev("clock_in", "09:00"), ev("break_start", "10:00", 30), ev("break_end", "10:30")];
    expect(screen(events, "14:00")).toMatchObject({ minutes: 270, finish: ms("17:00") });
  });

  it("adds the second session to the first after clocking in again", () => {
    expect(screen([ev("clock_in", "09:00"), ev("clock_out", "13:00"), ev("clock_in", "13:01")], "14:00")).toMatchObject({ minutes: 299, finish: ms("17:01") });
  });

  it("shows the end of the last back-to-back shift as the finish from the start", () => {
    expect(screen([ev("clock_in", "09:00")], "10:00")).toMatchObject({ minutes: 60, finish: ms("17:00") });
  });

  it("shows only the current shift's finish when there is a gap before the next", () => {
    expect(screen([ev("clock_in", "07:00")], "08:00", split)).toMatchObject({ finish: ms("11:00") });
  });

  it("does not use 'Starts' for someone already working when a later shift is still ahead", () => {
    expect(screen([ev("clock_in", "07:00")], "11:30", split)).toMatchObject({ label: "Working", minutes: 270 });
  });

  it("counts an early clock-in from the shift start", () => {
    expect(screen([ev("clock_in", "08:30")], "10:00")).toMatchObject({ minutes: 60 });
  });
});

describe("approved hours worked before the shifts", () => {
  it("are not hidden by the scheduled hours on the timer", () => {
    const { sessions } = replayClock([ev("clock_in", "07:00"), ev("clock_out", "08:00"), ev("clock_in", "09:00")]);
    const windows = [{ startMs: ms("07:00"), endMs: ms("08:00") }];
    expect(wholeDayClock({ sessions, shifts: backToBack, windows, nowMs: ms("16:30") }).shift!.scheduledMinutes).toBe(540);
  });
});

describe("what the installed Tracker App is sent while waiting", () => {
  it("shows the earlier hours even though its count starts from the poll", () => {
    const shift = { startMs: ms("13:00"), finishMs: ms("17:00"), scheduledMinutes: 480, countFromMs: ms("10:00"), heldMs: 120 * MIN };
    const input: HeaderClockInput = { state: "working", sessionStartMs: ms("10:00"), breakDoneMs: 0, breakStartMs: null, breakPlannedMinutes: null, breakGrace: true, shift, extraWindows: [] };
    expect(headerClock(input, ms("12:00")).workedMs).toBe(120 * MIN);
  });
});

describe("switching to the next client before the first ends", () => {
  it("lets the clock run to the next shift's end", () => {
    const limit = stopLimit({ nowMs: ms("12:55"), hasSchedule: true, shifts: backToBack, clientId: "b", workedMsByClient: new Map(), workedMsToday: 235 * MIN, dailyCapMinutes: null, companyDefaultCapMinutes: 480, approvedWindows: [] });
    expect(limit).toMatchObject({ limitMs: ms("17:00"), reason: "shift_end" });
  });
});

describe("a late start within grace across back-to-back shifts", () => {
  const bill = (events: ClockEventLite[]) => dayBilling({ sessions: replayClock(events).sessions, shifts: backToBack, windows: [], billable: true });

  it("moves the end of the day when one session runs across both", () => {
    expect(screen([ev("clock_in", "09:04")], "14:00").finish).toBe(ms("17:04"));
    expect(bill([ev("clock_in", "09:04"), ev("clock_out", "17:04")])).toMatchObject({ earlyLeaveMinutes: 0, lateMinutes: 0, billableIn: ms("09:00"), billableOut: ms("17:00"), workedMinutes: 480 });
  });

  it("calls leaving at 5:00 four minutes early, as on a single shift", () => {
    expect(bill([ev("clock_in", "09:04"), ev("clock_out", "17:00")])).toMatchObject({ earlyLeaveMinutes: 4, billableOut: ms("16:56") });
  });

  it("still moves the end of the day when the clock stopped at the first client's moved finish and started again, by the minute missed too", () => {
    const events = [ev("clock_in", "09:04"), ev("clock_out", "13:04"), ev("clock_in", "13:05")];
    expect(screen(events, "14:00").finish).toBe(ms("17:05"));
    expect(bill([...events, ev("clock_out", "17:05")])).toMatchObject({ lateMinutes: 0, earlyLeaveMinutes: 0, billableOut: ms("17:00") });
  });
});

describe("the shift on screen", () => {
  it("drops a first shift nobody attended once it is over", () => {
    const now = shiftNow({ sessions: replayClock([ev("clock_in", "13:00")]).sessions, shifts: backToBack, nowMs: ms("14:00") });
    expect(now).toMatchObject({ readsFromMs: ms("13:00"), lateMinutes: 0, finishMs: ms("17:00") });
  });
});

describe("handoverAfter", () => {
  it("names when this client's shift ends and which client follows", () => {
    expect(handoverAfter(backToBack, "a", ms("10:00"))).toEqual({ endsMs: ms("13:00"), clientId: "a", nextClientId: "b", nextStartsMs: ms("13:00") });
  });
  it("still answers at the moment the clock stops", () => {
    expect(handoverAfter(backToBack, "a", ms("13:00"))).toMatchObject({ nextClientId: "b" });
  });
  it("looks at the shift that just ended when the same client comes back later", () => {
    const splitDay = shiftsOn([entry("07:00", "09:00", "a"), entry("09:00", "11:00", "b"), entry("11:00", "13:00", "a")], PHX, DATE);
    expect(handoverAfter(splitDay, "a", ms("09:00") - 20 * MIN)).toMatchObject({ nextClientId: "b" });
  });
  it("is null on the last client of the day and with no client", () => {
    expect(handoverAfter(backToBack, "b", ms("14:00"))).toBeNull();
    expect(handoverAfter(backToBack, null, ms("10:00"))).toBeNull();
  });
});

describe("approved time just before a shift", () => {
  it("stays on the timer once the shift starts", () => {
    const { sessions } = replayClock([ev("clock_in", "08:00")]);
    const whole = wholeDayClock({ sessions, shifts: backToBack, windows: [{ startMs: ms("08:00"), endMs: ms("09:00") }], nowMs: ms("09:30") });
    expect(whole.sessionStartMs).toBe(ms("08:00"));
    expect(whole.shift).toMatchObject({ countFromMs: ms("08:00"), scheduledMinutes: 540 });
  });
});

describe("coming back late for the second of two back-to-back shifts", () => {
  it("is still shown as late", () => {
    const { sessions } = replayClock([ev("clock_in", "09:00"), ev("clock_out", "13:00"), ev("clock_in", "13:20")]);
    expect(shiftNow({ sessions, shifts: backToBack, nowMs: ms("14:00") })).toMatchObject({ lateMinutes: 20, readsFromMs: ms("09:00") });
  });
});

describe("a stop at a client's hand-over", () => {
  it("is recognised when grace moved the stop a few minutes, and not otherwise", () => {
    expect(nearHandover(ms("13:00"), ms("13:00"))).toBe(true);
    expect(nearHandover(ms("13:00"), ms("13:03"))).toBe(true);
    expect(nearHandover(ms("13:00"), ms("17:00"))).toBe(false);
    expect(nearHandover(ms("13:00"), ms("11:00"))).toBe(false);
    expect(nearHandover(ms("13:00"), null)).toBe(false);
  });
});

describe("late marks after a grace stop at the hand-over", () => {
  const bill = (events: ClockEventLite[]) => dayBilling({ sessions: replayClock(events).sessions, shifts: backToBack, windows: [], billable: true });
  const first = [ev("clock_in", "09:03"), ev("clock_out", "13:03")];

  it("marks a late return, which the grace minutes of the first shift used to hide", () => {
    const events = [...first, ev("clock_in", "13:20"), ev("clock_out", "17:03")];
    expect(bill(events)).toMatchObject({ lateMinutes: 20 });
    expect(shiftNow({ sessions: replayClock(events).sessions, shifts: backToBack, nowMs: ms("17:03") })).toMatchObject({ lateMinutes: 20 });
  });

  it("allows the 5 minutes of grace from where the first shift really ended, and moves the finish by what was missed", () => {
    expect(bill([...first, ev("clock_in", "13:07"), ev("clock_out", "17:07")])).toMatchObject({ lateMinutes: 0, earlyLeaveMinutes: 0, workedMinutes: 480, billableIn: ms("09:00"), billableOut: ms("17:00") });
  });

  it("counts a return straight away as on time", () => {
    expect(bill([...first, ev("clock_in", "13:03"), ev("clock_out", "17:03")])).toMatchObject({ lateMinutes: 0, earlyLeaveMinutes: 0, workedMinutes: 480, billableOut: ms("17:00") });
  });

  it("reads someone who never came back as away for the whole second shift", () => {
    expect(bill(first)).toMatchObject({ lateMinutes: 0, earlyLeaveMinutes: 240 });
  });

  it("still counts one session that works through the boundary", () => {
    expect(bill([ev("clock_in", "09:03"), ev("clock_out", "17:03")])).toMatchObject({ lateMinutes: 0, earlyLeaveMinutes: 0, billableIn: ms("09:00"), billableOut: ms("17:00") });
  });
});
