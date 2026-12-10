import { describe, expect, it } from "vitest";
import { arizonaRange, unscheduledGaps, type ScheduleLite } from "./schedule";

const entry = (zone: string): ScheduleLite => ({ effectiveFrom: "2030-01-01", effectiveTo: null, startTime: "09:00", endTime: "13:00", weekdays: [1, 2, 3, 4, 5], breakMinutes: 0, zone });

describe("arizonaRange", () => {
  it("says what an Eastern shift is in Arizona, following daylight saving", () => {
    expect(arizonaRange(entry("America/New_York"), "2030-07-01")).toBe("6:00 AM - 10:00 AM");
    expect(arizonaRange(entry("America/New_York"), "2030-03-04")).toBe("7:00 AM - 11:00 AM");
  });
  it("is nothing for a zone on the same clock", () => {
    expect(arizonaRange(entry("America/Phoenix"), "2030-07-01")).toBeNull();
    expect(arizonaRange(entry("America/Los_Angeles"), "2030-07-01")).toBeNull();
    expect(arizonaRange(entry("America/Los_Angeles"), "2030-03-04")).toBe("10:00 AM - 2:00 PM");
  });
});

describe("unscheduledGaps", () => {
  const row = (startTime: string, endTime: string, zone = "America/Phoenix", weekdays = [1, 2, 3, 4, 5]) => ({ startTime, endTime, zone, weekdays });
  const FROM = "2030-07-01"; // a Monday

  it("finds the gap between shifts kept in different zones", () => {
    expect(unscheduledGaps([row("11:00", "15:00", "America/New_York"), row("13:00", "17:00")], [], FROM)).toEqual([{ from: "12:00", to: "13:00" }]);
  });
  it("compares what is entered with what is already saved", () => {
    expect(unscheduledGaps([row("13:00", "17:00")], [row("07:00", "11:00")], FROM)).toEqual([{ from: "11:00", to: "13:00" }]);
    expect(unscheduledGaps([row("11:00", "15:00")], [row("07:00", "11:00")], FROM)).toEqual([]);
  });
  it("says nothing about a gap that is only between saved shifts", () => {
    expect(unscheduledGaps([row("17:00", "18:00")], [row("07:00", "11:00"), row("13:00", "17:00")], FROM)).toEqual([]);
  });
  it("follows night shifts past midnight", () => {
    expect(unscheduledGaps([row("22:00", "02:00"), row("04:00", "08:00", "America/Phoenix", [2, 3, 4, 5, 6])], [], FROM)).toEqual([{ from: "02:00", to: "04:00" }]);
  });
  it("puts each shift on the right Arizona day when the zone is a day ahead", () => {
    // Manila Tuesday 01:00-05:00 is Arizona Monday 10:00-14:00.
    expect(unscheduledGaps([row("01:00", "05:00", "Asia/Manila", [2])], [row("07:00", "09:00", "America/Phoenix", [1])], FROM)).toEqual([{ from: "09:00", to: "10:00" }]);
  });
  it("does not call a night's rest or a different day a gap", () => {
    expect(unscheduledGaps([row("09:00", "17:00")], [], FROM)).toEqual([]);
    expect(unscheduledGaps([row("09:00", "13:00", "America/Phoenix", [1]), row("15:00", "17:00", "America/Phoenix", [3])], [], FROM)).toEqual([]);
  });
});
