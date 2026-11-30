import { describe, expect, it } from "vitest";
import { monthGrid, parseMonth, shiftMonth } from "./calendar";

describe("the month grid", () => {
  it("is whole weeks starting on Sunday", () => {
    expect(monthGrid("2026-02")).toHaveLength(4); // 1 Feb 2026 is a Sunday
    expect(monthGrid("2026-12")[0]![0]).toBe("2026-11-29");
    expect(monthGrid("2026-12").at(-1)!.at(-1)).toBe("2027-01-02");
    for (const week of monthGrid("2028-02")) expect(week).toHaveLength(7);
    expect(monthGrid("2028-02").flat()).toContain("2028-02-29");
  });

  it("steps across years", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  });

  it("falls back to this month for anything that is not a month", () => {
    for (const bad of ["2026-13", "2026-00", "26-1", "", undefined, "1999-12", "2101-01", ["2026-01"]]) {
      expect(parseMonth(bad, "2026-11-28")).toBe("2026-11");
    }
    expect(parseMonth("2027-03", "2026-11-28")).toBe("2027-03");
  });
});
