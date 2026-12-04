import { formatInTimeZone, fromZonedTime } from "date-fns-tz";

// Turning a date and time typed in a person's own zone ("2026-12-05T09:30", from a datetime-local box) into an instant, safely across
// daylight saving: a time the clock skips is refused, and a time the form itself showed keeps the instant it came from (in the hour that
// repeats in autumn, converting the text back could land an hour off).

const FORMAT = "yyyy-MM-dd'T'HH:mm";

export function resolveTypedTime(typed: string, zone: string, existing?: Date | null): Date | null {
  if (existing && formatInTimeZone(existing, zone, FORMAT) === typed) return existing;
  const at = fromZonedTime(`${typed}:00`, zone);
  if (Number.isNaN(at.getTime()) || formatInTimeZone(at, zone, FORMAT) !== typed) return null;
  return at;
}

/** A real calendar day written YYYY-MM-DD (not 2026-13-40 or February 30). */
export function isCalendarDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const t = Date.parse(`${day}T12:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === day;
}
