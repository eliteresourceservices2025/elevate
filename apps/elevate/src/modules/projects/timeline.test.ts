import { describe, expect, it } from "vitest";
import { barFor, dragged, orderedDates, parseZoom, rangeFor, sameDrag, shiftFrom, ticks } from "./timeline";

const week = (from: string) => rangeFor(from, "weeks", from);

describe("the shown range", () => {
  it("is 4 weeks or 26 weeks from a Sunday", () => {
    expect(rangeFor("2026-12-02", "weeks", "2026-11-29")).toEqual({ first: "2026-11-29", last: "2026-12-26", days: 28 });
    expect(rangeFor("2026-12-02", "months", "2026-11-29")).toEqual({ first: "2026-11-29", last: "2027-05-29", days: 182 });
  });

  it("starts a week before this one for anything that is not a day", () => {
    for (const bad of ["nonsense", "", undefined, "1999-12-31", "2101-01-01", ["2026-12-02"]]) {
      expect(rangeFor(bad, "months", "2026-11-29")).toMatchObject({ first: "2026-11-22", days: 182 });
    }
  });

  it("moves by one week or four weeks, and knows two zooms", () => {
    expect(shiftFrom("2026-11-29", "weeks", 1)).toBe("2026-12-06");
    expect(shiftFrom("2027-01-03", "months", -1)).toBe("2026-12-06");
    expect(parseZoom("months")).toBe("months");
    expect(parseZoom("years")).toBe("weeks");
  });
});

describe("where a bar sits", () => {
  it("covers whole days, across a leap day", () => {
    expect(barFor({ startDate: "2028-02-28", dueDate: "2028-03-01" }, week("2028-02-27"))).toEqual({ offset: 1, length: 3, cutStart: false, cutEnd: false, reversed: false });
  });

  it("is cut at the edges and says so", () => {
    expect(barFor({ startDate: "2026-11-01", dueDate: "2026-12-01" }, week("2026-11-29"))).toMatchObject({ offset: 0, length: 3, cutStart: true, cutEnd: false });
    expect(barFor({ startDate: "2026-12-25", dueDate: "2027-01-05" }, week("2026-11-29"))).toMatchObject({ offset: 26, length: 2, cutStart: false, cutEnd: true });
  });

  it("is one day with one date, and one day on the due date when the start is after it", () => {
    expect(barFor({ startDate: null, dueDate: "2026-12-04" }, week("2026-11-29"))).toMatchObject({ offset: 5, length: 1, reversed: false });
    expect(barFor({ startDate: "2026-12-04", dueDate: null }, week("2026-11-29"))).toMatchObject({ offset: 5, length: 1 });
    expect(barFor({ startDate: "2026-12-09", dueDate: "2026-12-04" }, week("2026-11-29"))).toMatchObject({ offset: 5, length: 1, reversed: true });
  });

  it("is nothing without dates or outside the range", () => {
    expect(barFor({ startDate: null, dueDate: null }, week("2026-11-29"))).toBeNull();
    expect(barFor({ startDate: null, dueDate: "2026-11-28" }, week("2026-11-29"))).toBeNull();
    expect(barFor({ startDate: "2026-12-27", dueDate: "2026-12-30" }, week("2026-11-29"))).toBeNull();
  });
});

describe("dragging", () => {
  const both = { startDate: "2026-12-01", dueDate: "2026-12-03" };
  it("moves both dates, over month and year ends", () => {
    expect(dragged(both, "move", 30)).toEqual({ startDate: "2026-12-31", dueDate: "2027-01-02" });
    expect(dragged({ startDate: null, dueDate: "2026-12-03" }, "move", 1)).toEqual({ startDate: null, dueDate: "2026-12-04" });
    expect(dragged({ startDate: "2026-12-03", dueDate: null }, "move", -1)).toEqual({ startDate: "2026-12-02", dueDate: null });
    expect(dragged(both, "move", 0)).toEqual(both);
  });

  it("changes one end, and never crosses the other", () => {
    expect(dragged(both, "end", -10)).toEqual({ startDate: "2026-12-01", dueDate: "2026-12-01" });
    expect(dragged(both, "start", 10)).toEqual({ startDate: "2026-12-03", dueDate: "2026-12-03" });
    expect(dragged({ startDate: null, dueDate: "2026-12-03" }, "start", -2)).toEqual({ startDate: "2026-12-01", dueDate: "2026-12-03" });
    expect(dragged({ startDate: "2026-12-03", dueDate: null }, "end", 2)).toEqual({ startDate: "2026-12-03", dueDate: "2026-12-05" });
  });

  it("treats a reversed pair as the one day it is drawn on", () => {
    expect(dragged({ startDate: "2026-12-09", dueDate: "2026-12-04" }, "move", 1)).toEqual({ startDate: "2026-12-05", dueDate: "2026-12-05" });
    expect(dragged({ startDate: "2026-12-09", dueDate: "2026-12-04" }, "move", 0)).toEqual({ startDate: "2026-12-09", dueDate: "2026-12-04" });
  });
});

describe("a start date is never after the due date", () => {
  const saved = { startDate: "2026-12-10", dueDate: "2026-12-12" };
  it("moves the other date when one passes it", () => {
    expect(orderedDates(saved, { dueDate: "2026-12-05" })).toEqual({ ok: true, startDate: "2026-12-05", dueDate: "2026-12-05" });
    expect(orderedDates(saved, { startDate: "2026-12-20" })).toEqual({ ok: true, startDate: "2026-12-20", dueDate: "2026-12-20" });
    expect(orderedDates(saved, { dueDate: null })).toEqual({ ok: true, startDate: "2026-12-10", dueDate: null });
  });

  it("refuses both the wrong way round, and leaves an old reversed pair alone", () => {
    expect(orderedDates({ startDate: null, dueDate: null }, { startDate: "2026-12-09", dueDate: "2026-12-01" })).toEqual({ ok: false, error: "The start date is after the due date." });
    expect(orderedDates({ startDate: "2026-12-09", dueDate: "2026-12-01" }, {})).toEqual({ ok: true, startDate: "2026-12-09", dueDate: "2026-12-01" });
  });
});

describe("the names above the days", () => {
  it("names each week, or each month where it starts", () => {
    expect(ticks(rangeFor("2026-11-29", "weeks", "2026-11-29"), "weeks").map((t) => [t.offset, t.label])).toEqual([[0, "Nov 29"], [7, "Dec 6"], [14, "Dec 13"], [21, "Dec 20"]]);
    expect(ticks(rangeFor("2026-12-06", "months", "2026-12-06"), "months")[1]).toEqual({ offset: 26, label: "Jan 2027" });
  });

  it("names the part-month at the start when there is room for it", () => {
    expect(ticks(rangeFor("2026-11-22", "months", "2026-11-22"), "months").slice(0, 2)).toEqual([{ offset: 0, label: "Nov" }, { offset: 9, label: "Dec 2026" }]);
    expect(ticks(rangeFor("2026-11-29", "months", "2026-11-29"), "months")[0]).toEqual({ offset: 2, label: "Dec 2026" }); // two days of November: no room
  });
});

describe("a drag that has not moved a whole day", () => {
  it("is the same drag, so nothing is drawn again", () => {
    const one = { cardId: "a", grab: "move" as const, days: 1 };
    expect(sameDrag(one, { ...one })).toBe(true);
    expect(sameDrag(one, { ...one, days: 2 })).toBe(false);
    expect(sameDrag(one, { ...one, grab: "end" })).toBe(false);
    expect(sameDrag(null, one)).toBe(false);
  });
});
