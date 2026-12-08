import { describe, expect, it } from "vitest";
import { fromZonedTime } from "date-fns-tz";
import { rulesByDay } from "./billing";
import { buildDays, replayClock, type ClockEventLite } from "./clock";
import type { ScheduleLite } from "./schedule";
import { billableToday, summarizeToday } from "./today-totals";

const MIN = 60_000;
const s = (from: number, to: number, clientId: string | null, projectId: string | null) => ({ from: from * MIN, to: to * MIN, clientId, projectId });

describe("today's time for the Tracker App", () => {
  it("is zero with nothing worked", () => {
    expect(summarizeToday([])).toEqual({ totalMs: 0, byWork: [] });
  });

  it("adds up the total and the time for each client and project, breaks already left out", () => {
    const got = summarizeToday([s(0, 60, "c1", "p1"), s(75, 105, "c1", "p1"), s(105, 120, "c1", null), s(120, 150, "c2", null)]);
    expect(got.totalMs).toBe(135 * MIN);
    expect(got.byWork).toEqual([
      { clientId: "c1", projectId: "p1", ms: 90 * MIN },
      { clientId: "c1", projectId: null, ms: 15 * MIN },
      { clientId: "c2", projectId: null, ms: 30 * MIN },
    ]);
  });

  it("counts time with no client in the total but gives it no line", () => {
    const got = summarizeToday([s(0, 30, null, null), s(30, 40, "c1", null)]);
    expect(got.totalMs).toBe(40 * MIN);
    expect(got.byWork).toEqual([{ clientId: "c1", projectId: null, ms: 10 * MIN }]);
  });

  it("ignores empty or backwards stretches", () => {
    expect(summarizeToday([s(10, 10, "c1", null), s(20, 10, "c1", null)]).totalMs).toBe(0);
  });
});

describe("whole milliseconds (the Tracker App reads whole numbers)", () => {
  it("rounds fractional stretches, so one decimal never makes the app unable to read the answer", () => {
    const got = summarizeToday([
      { from: 0.4, to: 54.969970703125, clientId: "c1", projectId: null },
      { from: 100.2, to: 200.9, clientId: "c1", projectId: "p1" },
    ]);
    expect(Number.isInteger(got.totalMs)).toBe(true);
    expect(got.byWork.every((l) => Number.isInteger(l.ms))).toBe(true);
    expect(got.totalMs).toBe(155);
  });
});

describe("billable today (the same totals My time reads)", () => {
  const PHX = "America/Phoenix";
  const DATE = "2030-03-04"; // a Monday
  const at = (time: string) => fromZonedTime(`${DATE}T${time}:00`, PHX).getTime();
  const schedule: ScheduleLite = { effectiveFrom: "2030-01-01", effectiveTo: null, startTime: "09:00", endTime: "17:00", weekdays: [1, 2, 3, 4, 5], breakMinutes: 30, zone: PHX };
  const book = rulesByDay({ rulesFrom: "2030-01-01", schedules: [schedule], zone: PHX, windows: [], holidays: new Set(), billable: true });
  const ev = (type: ClockEventLite["type"], time: string, clientId: string | null = null, projectId: string | null = null): ClockEventLite => ({ type, at: at(time), clientId, projectId });
  const today = (events: ClockEventLite[], now: string) => billableToday(buildDays(events, PHX, at(now), book)[0], replayClock(events).sessions, at(now));

  it("leaves out the time before the shift, from the total and from the project it was clocked in on", () => {
    const got = today([ev("clock_in", "08:40", "c1", "p1"), ev("switch_client", "09:00", "c1", "p2")], "10:00");
    expect(got.totalMs).toBe(60 * MIN);
    expect(got.byWork).toEqual([{ clientId: "c1", projectId: "p2", ms: 60 * MIN }]);
  });

  it("shares a client's counted minutes between its projects, so the lines add up to the total", () => {
    const got = today([ev("clock_in", "08:50", "c1", "p1"), ev("switch_client", "09:30", "c1", "p2"), ev("switch_client", "10:00", "c2")], "10:15");
    expect(got.totalMs).toBe(75 * MIN);
    expect(got.byWork).toEqual([
      { clientId: "c1", projectId: "p1", ms: 30 * MIN },
      { clientId: "c1", projectId: "p2", ms: 30 * MIN },
      { clientId: "c2", projectId: null, ms: 15 * MIN },
    ]);
  });

  it("is zero with no day", () => {
    expect(billableToday(undefined, [], at("10:00"))).toEqual({ totalMs: 0, byWork: [] });
  });
});
