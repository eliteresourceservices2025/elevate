import { describe, expect, it } from "vitest";
import { headerClock, leaveEarlyText, type HeaderClockInput } from "./header-clock";

const MIN = 60_000;
const at = (hhmm: string) => Date.parse(`2026-12-07T${hhmm}:00Z`);
const shift = { startMs: at("09:00"), finishMs: at("17:00"), scheduledMinutes: 420, countFromMs: at("09:00") };

const working = (over: Partial<HeaderClockInput> = {}): HeaderClockInput => ({
  state: "working",
  sessionStartMs: at("08:50"),
  breakDoneMs: 0,
  breakStartMs: null,
  breakPlannedMinutes: null,
  breakGrace: true,
  shift,
  extraWindows: [],
  ...over,
});

describe("headerClock", () => {
  it("waits for the shift when clocked in early", () => {
    const v = headerClock(working(), at("08:55"));
    expect(v).toMatchObject({ waitingForStart: true, label: "Starts", workedMs: 0, minutesEarly: 485 });
  });

  it("counts from the shift start, not the clock-in", () => {
    const v = headerClock(working(), at("10:00"));
    expect(v).toMatchObject({ waitingForStart: false, label: "Working", workedMs: 60 * MIN, timeMs: 60 * MIN });
  });

  it("stops at the scheduled hours until the finish time", () => {
    expect(headerClock(working(), at("16:30")).workedMs).toBe(420 * MIN);
  });

  it("counts as clocked, with no early warning, while approved extra hours cover now", () => {
    const v = headerClock(working({ extraWindows: [{ startMs: at("08:00"), endMs: at("12:00") }] }), at("10:00"));
    expect(v).toMatchObject({ workedMs: 70 * MIN, minutesEarly: 0, shift: null });
  });

  it("says how many whole minutes early a clock-out would be", () => {
    expect(headerClock(working(), at("16:59")).minutesEarly).toBe(1);
    expect(headerClock(working(), at("16:59") + 59_000).minutesEarly).toBe(1);
    expect(headerClock(working(), at("17:00")).minutesEarly).toBe(0);
  });

  it("counts the break down, then grace, then over", () => {
    const onBreak = working({ state: "break", breakStartMs: at("12:00"), breakPlannedMinutes: 15 });
    expect(headerClock(onBreak, at("12:10"))).toMatchObject({ label: "Break left", timeMs: 5 * MIN, workedMs: 180 * MIN });
    expect(headerClock(onBreak, at("12:18"))).toMatchObject({ label: "Break grace", timeMs: 3 * MIN, overRed: false });
    expect(headerClock(onBreak, at("12:25"))).toMatchObject({ label: "Over break by", timeMs: 10 * MIN, overRed: true });
  });

  it("counts an open-ended break up", () => {
    const v = headerClock(working({ state: "break", breakStartMs: at("12:00"), breakPlannedMinutes: null }), at("12:07"));
    expect(v).toMatchObject({ label: "On break", timeMs: 7 * MIN });
  });

  it("without a shift counts from the clock-in", () => {
    expect(headerClock(working({ shift: null }), at("09:50"))).toMatchObject({ workedMs: 60 * MIN, minutesEarly: 0 });
  });

  it("is all zero when clocked out", () => {
    expect(headerClock(working({ state: "out", sessionStartMs: null }), at("10:00"))).toMatchObject({ workedMs: 0, minutesEarly: 0, shift: null });
  });
});

describe("leaveEarlyText", () => {
  const time = (ms: number) => new Date(ms).toISOString().slice(11, 16);
  it("says nothing counts before the shift", () => {
    expect(leaveEarlyText(headerClock(working(), at("08:55")), time)).toBe("Your shift starts at 09:00. If you clock out now, nothing from this session is counted.");
  });
  it("names the finish and the minutes recorded as leaving early", () => {
    expect(leaveEarlyText(headerClock(working(), at("15:55")), time)).toBe("Your finish time today is 17:00. Clocking out now records 1h 05m as leaving early.");
  });
  it("has nothing to say once the finish is reached", () => {
    expect(leaveEarlyText(headerClock(working(), at("17:00")), time)).toBeNull();
  });
});
