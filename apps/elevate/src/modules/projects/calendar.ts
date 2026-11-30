import { addDays, addMonths, endOfMonth, endOfWeek, format, parseISO, startOfWeek } from "date-fns";

// The calendar's pure rules. A month is "yyyy-MM" and a day "yyyy-MM-dd": plain days, never instants, so no time zone can shift them.

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** The month in the address, or today's when it is not a month between 2000 and 2100. */
export function parseMonth(value: unknown, today: string): string {
  const match = typeof value === "string" ? MONTH.exec(value) : null;
  const year = Number(match?.[1]);
  return match && year >= 2000 && year <= 2100 ? (value as string) : today.slice(0, 7);
}

export function shiftMonth(month: string, by: number): string {
  return format(addMonths(parseISO(`${month}-01`), by), "yyyy-MM");
}

/** The weeks that cover a month, Sunday first, seven days each. */
export function monthGrid(month: string): string[][] {
  const first = parseISO(`${month}-01`);
  const last = format(endOfWeek(endOfMonth(first)), "yyyy-MM-dd");
  const weeks: string[][] = [];
  for (let day = startOfWeek(first); format(day, "yyyy-MM-dd") <= last; day = addDays(day, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => format(addDays(day, i), "yyyy-MM-dd")));
  }
  return weeks;
}
