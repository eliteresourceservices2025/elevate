import { describe, expect, it } from "vitest";
import { isCalendarDay, resolveTypedTime } from "./time-input";

describe("resolveTypedTime", () => {
  it("turns a typed time in a zone into its instant", () => {
    expect(resolveTypedTime("2026-12-05T09:30", "America/Phoenix")?.toISOString()).toBe("2026-12-05T16:30:00.000Z");
  });
  it("keeps the stored instant when the typed time is the one the form showed, even in the hour that repeats", () => {
    // 06:30Z on Nov 1, 2026 is 01:30 EST in New York, the second 01:30 of that night; converting "01:30" back would give 05:30Z.
    const stored = new Date("2026-11-01T06:30:00Z");
    expect(resolveTypedTime("2026-11-01T01:30", "America/New_York", stored)).toBe(stored);
  });
  it("refuses a time that does not exist in the zone (the hour skipped in spring)", () => {
    expect(resolveTypedTime("2026-03-08T02:30", "America/New_York")).toBeNull();
  });
});

describe("isCalendarDay", () => {
  it("accepts a real day and refuses a made-up one", () => {
    expect(isCalendarDay("2026-12-05")).toBe(true);
    expect(isCalendarDay("2026-13-40")).toBe(false);
    expect(isCalendarDay("2026-02-30")).toBe(false);
    expect(isCalendarDay("yesterday")).toBe(false);
  });
});
