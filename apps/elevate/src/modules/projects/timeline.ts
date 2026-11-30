import { addDays, differenceInCalendarDays, format, isValid, parseISO, startOfWeek } from "date-fns";

// The timeline's pure rules: the shown days, where a task's bar sits, what a drag does to its dates, and that a start date is never after
// the due date (also applied by the server in updateCard). Plain days ("yyyy-MM-dd"), never instants. No server imports.

export const ZOOMS = ["weeks", "months"] as const;
export type Zoom = (typeof ZOOMS)[number];
export const parseZoom = (value: unknown): Zoom => (value === "months" ? "months" : "weeks");

export type Range = { first: string; last: string; days: number };
export type Dates = { startDate: string | null; dueDate: string | null };

const SHOWN_DAYS: Record<Zoom, number> = { weeks: 28, months: 182 };
const STEP_DAYS: Record<Zoom, number> = { weeks: 7, months: 28 };

const day = (date: Date) => format(date, "yyyy-MM-dd");
const plus = (date: string, days: number) => day(addDays(parseISO(date), days));
const between = (from: string, to: string) => differenceInCalendarDays(parseISO(to), parseISO(from));
const isDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= "2000-01-01" && value <= "2100-12-31" && isValid(parseISO(value));

/** The days shown: whole weeks from a Sunday. Without a day in the address, from a week before this one. */
export function rangeFor(from: unknown, zoom: Zoom, today: string): Range {
  const start = isDay(from) ? startOfWeek(parseISO(from)) : addDays(startOfWeek(parseISO(today)), -7);
  // eslint-disable-next-line security/detect-object-injection -- `zoom` is a typed key
  const days = SHOWN_DAYS[zoom];
  return { first: day(start), last: day(addDays(start, days - 1)), days };
}

export function shiftFrom(first: string, zoom: Zoom, direction: -1 | 1): string {
  // eslint-disable-next-line security/detect-object-injection -- `zoom` is a typed key
  return plus(first, direction * STEP_DAYS[zoom]);
}

export type Bar = { offset: number; length: number; cutStart: boolean; cutEnd: boolean; reversed: boolean };

/** The whole days a task covers: one day with one date, and the due day alone when the start was saved after it. */
function covered({ startDate, dueDate }: Dates): { from: string; to: string; reversed: boolean } | null {
  const to = dueDate ?? startDate;
  if (!to) return null;
  const reversed = Boolean(startDate && dueDate && startDate > dueDate);
  return { from: reversed ? to : (startDate ?? to), to, reversed };
}

/** Where the bar sits in the shown days, cut at the edges. Null: no dates, or wholly outside. */
export function barFor(dates: Dates, range: Range): Bar | null {
  const span = covered(dates);
  if (!span || span.to < range.first || span.from > range.last) return null;
  const from = span.from < range.first ? range.first : span.from;
  const to = span.to > range.last ? range.last : span.to;
  return { offset: between(range.first, from), length: between(from, to) + 1, cutStart: span.from < range.first, cutEnd: span.to > range.last, reversed: span.reversed };
}

export type Grab = "move" | "start" | "end";

/** The dates after dragging the whole bar or one end by whole days. An end never crosses the other. */
export function dragged(dates: Dates, grab: Grab, days: number): Dates {
  if (days === 0) return dates;
  const span = covered(dates);
  if (!span) return dates;
  // A reversed pair is drawn as its due day, so that is what is being moved.
  const { startDate, dueDate } = span.reversed ? { startDate: dates.dueDate, dueDate: dates.dueDate } : dates;
  if (grab === "move") return { startDate: startDate && plus(startDate, days), dueDate: dueDate && plus(dueDate, days) };
  if (grab === "start") {
    const moved = plus(span.from, days);
    return { startDate: dueDate && moved > dueDate ? dueDate : moved, dueDate };
  }
  const moved = plus(span.to, days);
  return { startDate, dueDate: startDate && moved < startDate ? startDate : moved };
}

/**
 * The dates to save for a change. Setting one date past the other moves the other to the same day; sending both the wrong way round is
 * refused. A change that touches no date leaves the saved pair as it is.
 */
export function orderedDates(current: Dates, change: Partial<Dates>): ({ ok: true } & Dates) | { ok: false; error: string } {
  const setsStart = change.startDate !== undefined;
  const setsDue = change.dueDate !== undefined;
  let startDate = change.startDate !== undefined ? change.startDate : current.startDate;
  let dueDate = change.dueDate !== undefined ? change.dueDate : current.dueDate;
  if ((setsStart || setsDue) && startDate && dueDate && startDate > dueDate) {
    if (setsStart && setsDue) return { ok: false, error: "The start date is after the due date." };
    if (setsStart) dueDate = startDate;
    else startDate = dueDate;
  }
  return { ok: true, startDate, dueDate };
}

const NAME_ROOM = 8; // days: less than this at the start of "months" has no room for a name

/** The names above the days: each week, or each month where it starts (and the part-month at the start, when it fits). */
export function ticks(range: Range, zoom: Zoom): { offset: number; label: string }[] {
  const days = Array.from({ length: range.days }, (_, offset) => ({ offset, date: addDays(parseISO(range.first), offset) }));
  if (zoom === "weeks") return days.filter((d) => d.offset % 7 === 0).map((d) => ({ offset: d.offset, label: format(d.date, "MMM d") }));
  const months = days.filter((d) => d.date.getDate() === 1).map((d) => ({ offset: d.offset, label: format(d.date, "MMM yyyy") }));
  return (months[0]?.offset ?? 0) >= NAME_ROOM ? [{ offset: 0, label: format(parseISO(range.first), "MMM") }, ...months] : months;
}

export type Dragging = { cardId: string; grab: Grab; days: number };
/** A pointer that has not crossed into another day changes nothing on screen. */
export const sameDrag = (a: Dragging | null, b: Dragging | null): boolean => a?.cardId === b?.cardId && a?.grab === b?.grab && a?.days === b?.days;
