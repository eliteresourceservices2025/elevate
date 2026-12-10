// Pure schedule rules. No database and no clock: schedules and dates in, shifts and minutes out.
//
// A schedule is a dated shift pattern: start and end times and working weekdays in the SCHEDULE's time zone (the client's),
// so a US-hours shift stays 9 to 5 for the client whatever the daylight saving date. A shift belongs to the calendar day it
// STARTS in the PERSON's own zone, the same rule as attendance days, so a night shift worked from Manila is one day.

import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { DEFAULT_TIMEZONE, SECONDARY_TIMEZONE } from "@/lib/time";

const DAY_MS = 86_400_000;
const MINUTE = 60_000;

/** ISO weekdays: 1 = Monday ... 7 = Sunday. */
export const WEEKDAYS = [
  { n: 1, short: "Mon", long: "Monday" },
  { n: 2, short: "Tue", long: "Tuesday" },
  { n: 3, short: "Wed", long: "Wednesday" },
  { n: 4, short: "Thu", long: "Thursday" },
  { n: 5, short: "Fri", long: "Friday" },
  { n: 6, short: "Sat", long: "Saturday" },
  { n: 7, short: "Sun", long: "Sunday" },
] as const;

export type ScheduleLite = {
  /** First and last day it applies (yyyy-MM-dd, in the schedule zone); no end = still open. */
  effectiveFrom: string;
  effectiveTo: string | null;
  /** HH:mm in the schedule zone. An end at or before the start means the shift ends the next day. */
  startTime: string;
  endTime: string;
  weekdays: readonly number[];
  /** Planned unpaid break inside the shift. */
  breakMinutes: number;
  zone: string;
  /** The client this schedule is for; absent or null = no client. A person can hold several at once, for the same client or not. */
  clientId?: string | null;
  /** Minutes of work per scheduled day allotted to that client (absent or null = no separate limit). */
  allottedMinutesPerDay?: number | null;
  /** A change to one day (effectiveFrom = effectiveTo = that date): it replaces the same client's schedules on it. */
  dayChange?: boolean;
  /** A day change that turns the shift off: no work for that client. The times say which shift it was. */
  off?: boolean;
  /** The person's approved half days (see `withHalfDays`), the same map on each of their entries. */
  halfDays?: ReadonlyMap<string, HalfDayOff>;
};

/** Which half of a half-day leave the person is off; "unknown" for requests made before it was asked. */
export type HalfDayOff = "first" | "second" | "unknown";

/** The schedules with the person's approved half days (keyed by the day in their own zone), so every shift built from them is the half worked. */
export const withHalfDays = <T extends ScheduleLite>(schedules: readonly T[], halfDays: ReadonlyMap<string, HalfDayOff>): T[] =>
  halfDays.size === 0 ? [...schedules] : schedules.map((s) => ({ ...s, halfDays }));

export type Shift = { date: string; startMs: number; endMs: number; scheduledMinutes: number; schedule: ScheduleLite };

export const isValidTime = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

const parse = (date: string) => Date.parse(`${date}T00:00:00Z`);
export const addDays = (date: string, n: number) => new Date(parse(date) + n * DAY_MS).toISOString().slice(0, 10);
export const isoWeekday = (date: string) => ((new Date(parse(date)).getUTCDay() + 6) % 7) + 1;

/** Which half of this day (in the person's own zone) is off, when there is an approved half day. */
export const halfDayOn = (schedules: readonly ScheduleLite[], date: string): HalfDayOff | undefined => schedules.find((s) => s.halfDays)?.halfDays?.get(date);

/** The schedule in force on a calendar date of the schedule zone (the latest one that started). */
export function scheduleFor(schedules: readonly ScheduleLite[], date: string): ScheduleLite | null {
  let best: ScheduleLite | null = null;
  for (const s of schedules) {
    if (s.dayChange) continue;
    if (s.effectiveFrom <= date && (s.effectiveTo === null || date <= s.effectiveTo) && (best === null || s.effectiveFrom > best.effectiveFrom)) best = s;
  }
  return best;
}

/**
 * Every schedule in force on a calendar date of the schedule zone. Several can apply at once (their hours never cross). A day change replaces the
 * schedules of its client on its date; the result can include `off` rows, which are not shifts (callers that make shifts skip them).
 */
export function schedulesFor<T extends ScheduleLite>(schedules: readonly T[], date: string): T[] {
  const inForce = schedules.filter((s) => s.effectiveFrom <= date && (s.effectiveTo === null || date <= s.effectiveTo));
  const changed = new Set(inForce.filter((s) => s.dayChange).map((s) => s.clientId ?? null));
  return changed.size === 0 ? inForce : inForce.filter((s) => s.dayChange || !changed.has(s.clientId ?? null));
}

/** When a schedule's shift on its own calendar date starts and ends, as real instants. */
export function stretchOn(s: ScheduleLite, date: string): [number, number] {
  const startMs = fromZonedTime(`${date}T${s.startTime}:00`, s.zone).getTime();
  let endMs = fromZonedTime(`${date}T${s.endTime}:00`, s.zone).getTime();
  if (endMs <= startMs) endMs = fromZonedTime(`${addDays(date, 1)}T${s.endTime}:00`, s.zone).getTime();
  return [startMs, endMs];
}

/** The clients turned off by a day change for work that would have started on this day in the person's own zone. */
export function offClientsOn(schedules: readonly ScheduleLite[], personZone: string, date: string): Set<string | null> {
  const out = new Set<string | null>();
  for (const s of schedules) {
    if (s.off && formatInTimeZone(stretchOn(s, s.effectiveFrom)[0], personZone, "yyyy-MM-dd") === date) out.add(s.clientId ?? null);
  }
  return out;
}

/** The first shift, on the days around a changed date, that one of the changed shifts would cross. Null when none do. */
export function dayClash<T extends ScheduleLite>(effective: readonly T[], date: string): T | null {
  const around = [addDays(date, -1), date, addDays(date, 1)].flatMap((d) => schedulesFor(effective, d).filter((s) => !s.off && s.weekdays.includes(isoWeekday(d))).map((s) => ({ s, d, range: stretchOn(s, d) })));
  for (const mine of around.filter((x) => x.s.dayChange && x.d === date)) {
    const other = around.find((x) => x !== mine && mine.range[0] < x.range[1] && x.range[0] < mine.range[1]);
    if (other) return other.s;
  }
  return null;
}

/** Every shift that starts on this calendar day in the person's own zone, earliest first (one per schedule). Empty on a rest day. */
export function shiftsOn(schedules: readonly ScheduleLite[], personZone: string, date: string): Shift[] {
  const shifts: Shift[] = [];
  // The schedule zone can be a day ahead of or behind the person, so look a day either side.
  for (const d of [addDays(date, -1), date, addDays(date, 1)]) {
    for (const s of schedulesFor(schedules, d)) {
      if (s.off || !s.weekdays.includes(isoWeekday(d))) continue;
      const startMs = fromZonedTime(`${d}T${s.startTime}:00`, s.zone).getTime();
      let endMs = fromZonedTime(`${d}T${s.endTime}:00`, s.zone).getTime();
      if (endMs <= startMs) endMs = fromZonedTime(`${addDays(d, 1)}T${s.endTime}:00`, s.zone).getTime();
      if (formatInTimeZone(startMs, personZone, "yyyy-MM-dd") === date) {
        shifts.push({ date, startMs, endMs, scheduledMinutes: Math.max(0, Math.round((endMs - startMs) / MINUTE) - s.breakMinutes), schedule: s });
      }
    }
  }
  shifts.sort((a, b) => a.startMs - b.startMs);
  const off = halfDayOn(schedules, date);
  return off === "first" || off === "second" ? workedHalf(shifts, off) : shifts;
}

/**
 * The half of the day still worked on a half-day leave: half the paid minutes, taken from the start of the day when the second half is off and
 * from the end when the first is. A shift cut short has no scheduled break and its client allotment shrinks with it.
 */
function workedHalf(shifts: readonly Shift[], off: "first" | "second"): Shift[] {
  let left = Math.floor(shifts.reduce((sum, s) => sum + s.scheduledMinutes, 0) / 2);
  const kept: Shift[] = [];
  for (const shift of off === "second" ? shifts : [...shifts].reverse()) {
    if (left <= 0) break;
    const take = Math.min(left, shift.scheduledMinutes);
    left -= take;
    if (take === shift.scheduledMinutes) {
      kept.push(shift);
      continue;
    }
    const allotted = shift.schedule.allottedMinutesPerDay;
    kept.push({
      ...shift,
      startMs: off === "first" ? shift.endMs - take * MINUTE : shift.startMs,
      endMs: off === "second" ? shift.startMs + take * MINUTE : shift.endMs,
      scheduledMinutes: take,
      schedule: { ...shift.schedule, breakMinutes: 0, allottedMinutesPerDay: allotted == null ? allotted : Math.floor((allotted * take) / shift.scheduledMinutes) },
    });
  }
  return off === "second" ? kept : kept.reverse();
}

/**
 * The day's shift as one: when a person has several schedules on a day, the flags, late and extra-hours rules see one shift
 * from the first start to the last end whose scheduled minutes add up (the gap between them is not scheduled time). With one schedule it is
 * that shift itself. Null on a rest day.
 */
export function shiftOn(schedules: readonly ScheduleLite[], personZone: string, date: string): Shift | null {
  const shifts = shiftsOn(schedules, personZone, date);
  if (shifts.length <= 1) return shifts[0] ?? null;
  const first = shifts[0];
  return {
    date,
    startMs: first.startMs,
    endMs: Math.max(...shifts.map((s) => s.endMs)),
    scheduledMinutes: shifts.reduce((sum, s) => sum + s.scheduledMinutes, 0),
    schedule: { ...first.schedule, breakMinutes: shifts.reduce((sum, s) => sum + s.schedule.breakMinutes, 0), clientId: null, allottedMinutesPerDay: null },
  };
}

/** A clock-in this long before a shift that starts after midnight still belongs to that shift's day. */
export const EARLY_NEXT_DAY_MS = 4 * 60 * MINUTE;

/** The next day's date when `refMs` is a clock-in ahead of its first shift: today has no shift still to come and that one starts within 4 hours. */
function earlyForNextDay(schedules: readonly ScheduleLite[], personZone: string, day: string, refMs: number): string | null {
  if (shiftsOn(schedules, personZone, day).some((s) => s.endMs > refMs)) return null;
  const next = addDays(day, 1);
  const first = shiftsOn(schedules, personZone, next)[0];
  return first && first.startMs - refMs <= EARLY_NEXT_DAY_MS ? next : null;
}

/** Yesterday's shift that is running at `refMs`, or about to start (only the later half of a night shift starts on the next calendar day). */
const runningFrom = (schedules: readonly ScheduleLite[], personZone: string, yesterday: string, refMs: number): Shift[] =>
  shiftsOn(schedules, personZone, yesterday).filter((s) => s.startMs - refMs <= (s.startMs > refMs ? EARLY_NEXT_DAY_MS : 0) && s.endMs > refMs);

/** The day a clock-in belongs to: its shift's day, even when the clock-in fell just before or after midnight; else the calendar day. */
export function workDayOf(schedules: readonly ScheduleLite[], personZone: string, refMs: number): string {
  const day = formatInTimeZone(refMs, personZone, "yyyy-MM-dd");
  const yesterday = addDays(day, -1);
  if (runningFrom(schedules, personZone, yesterday, refMs).length > 0) return yesterday;
  return earlyForNextDay(schedules, personZone, day, refMs) ?? day;
}

/**
 * The shifts that matter for work happening at `refMs` in the person's own zone: the shifts that start on that day, plus a shift that began
 * the day before and is still running (a night shift worked after midnight in the person's zone). `startMs` is where the day's limits start
 * counting: the start of that running shift, else midnight of the day.
 */
export function shiftsForWork(schedules: readonly ScheduleLite[], personZone: string, refMs: number): { day: string; shifts: Shift[]; startMs: number } {
  const day = formatInTimeZone(refMs, personZone, "yyyy-MM-dd");
  const running = runningFrom(schedules, personZone, addDays(day, -1), refMs);
  const ahead = running.length === 0 ? earlyForNextDay(schedules, personZone, day, refMs) : null;
  if (ahead) {
    const next = shiftsOn(schedules, personZone, ahead);
    return { day: ahead, shifts: next, startMs: next[0].startMs - EARLY_NEXT_DAY_MS };
  }
  const shifts = [...running, ...shiftsOn(schedules, personZone, day)].sort((a, b) => a.startMs - b.startMs);
  const midnight = fromZonedTime(`${day}T00:00:00`, personZone).getTime();
  let startMs = running.length > 0 ? Math.min(...running.map((s) => s.startMs)) : midnight;
  // The later half of a night shift starts after midnight: count from far enough back to include a clock-in made just before it.
  if (running.length > 0 && startMs > midnight) startMs -= EARLY_NEXT_DAY_MS;
  return { day, shifts, startMs };
}

/** The real-time stretches a schedule covers over some days around a date (each in its own zone), for comparing schedules in different zones. */
function stretchesAround(s: ScheduleLite, from: string): [number, number][] {
  const out: [number, number][] = [];
  for (let i = -1; i <= 8; i += 1) {
    const d = addDays(from, i);
    if (!s.weekdays.includes(isoWeekday(d))) continue;
    const startMs = fromZonedTime(`${d}T${s.startTime}:00`, s.zone).getTime();
    let endMs = fromZonedTime(`${d}T${s.endTime}:00`, s.zone).getTime();
    if (endMs <= startMs) endMs = fromZonedTime(`${addDays(d, 1)}T${s.endTime}:00`, s.zone).getTime();
    out.push([startMs, endMs]);
  }
  return out;
}

/** Whether two schedules of one person would put them in two places at once: any real-time stretch (compared in real instants, so different zones work) that crosses on some day. Dates are checked by the database. */
export function hoursOverlap(a: ScheduleLite, b: ScheduleLite): boolean {
  const from = a.effectiveFrom > b.effectiveFrom ? a.effectiveFrom : b.effectiveFrom;
  const bs = stretchesAround(b, from);
  return stretchesAround(a, from).some(([aStart, aEnd]) => bs.some(([bStart, bEnd]) => aStart < bEnd && bStart < aEnd));
}

/** Whether two schedules are ever in force on the same day. */
export const datesOverlap = (a: ScheduleLite, b: ScheduleLite) => (a.effectiveTo === null || a.effectiveTo >= b.effectiveFrom) && (b.effectiveTo === null || b.effectiveTo >= a.effectiveFrom);

/** The first schedule the candidate would clash with: in force on some of the same days with hours that cross. */
export const clashingSchedule = <T extends ScheduleLite>(existing: readonly T[], candidate: ScheduleLite): T | null =>
  existing.find((s) => datesOverlap(s, candidate) && hoursOverlap(s, candidate)) ?? null;

export type WeekShift<T extends ScheduleLite = ScheduleLite> = { schedule: T; startLabel: string; clientRange: string; secondaryRange: string };
export type WeekDay<T extends ScheduleLite = ScheduleLite> = { date: string; weekday: number; shifts: WeekShift<T>[] };

/**
 * Seven days from `from`, each with the shifts that apply, in the SCHEDULE's days and times (what HR typed). The second zone is shown beside
 * it, with its weekday when the shift falls on another day there.
 */
export function weekOf<T extends ScheduleLite>(schedules: readonly T[], from: string, secondaryZone = SECONDARY_TIMEZONE): WeekDay<T>[] {
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDays(from, i);
    const weekday = isoWeekday(date);
    const shifts = schedulesFor(schedules, date)
      .filter((s) => !s.off && s.weekdays.includes(weekday))
      .map((s) => {
        const startMs = fromZonedTime(`${date}T${s.startTime}:00`, s.zone).getTime();
        let endMs = fromZonedTime(`${date}T${s.endTime}:00`, s.zone).getTime();
        if (endMs <= startMs) endMs = fromZonedTime(`${addDays(date, 1)}T${s.endTime}:00`, s.zone).getTime();
        const otherDay = formatInTimeZone(startMs, secondaryZone, "yyyy-MM-dd") === date ? "" : `${formatInTimeZone(startMs, secondaryZone, "EEE")} `;
        const range = (zone: string) => `${formatInTimeZone(startMs, zone, "h:mm a")} - ${formatInTimeZone(endMs, zone, "h:mm a")}`;
        return { startMs, shift: { schedule: s, startLabel: formatInTimeZone(startMs, s.zone, "h:mm a"), clientRange: range(s.zone), secondaryRange: `${otherDay}${range(secondaryZone)}` } };
      })
      .sort((a, b) => a.startMs - b.startMs)
      .map((x) => x.shift);
    return { date, weekday, shifts };
  });
}

/** Whether the person has any schedule at all in force around this date (so a day with no shift is a rest day, not "unscheduled"). */
export const hasScheduleAround = (schedules: readonly ScheduleLite[], date: string) =>
  [addDays(date, -1), date, addDays(date, 1)].some((d) => scheduleFor(schedules, d) !== null) || schedules.some((s) => s.dayChange && s.effectiveFrom === date);

/** Minutes late (counted from the shift start) when the first clock-in is later than the grace period; otherwise 0. */
export function lateMinutes(firstInMs: number, shift: Shift, graceMinutes: number): number {
  const late = (firstInMs - shift.startMs) / MINUTE;
  return late > graceMinutes ? Math.round(late) : 0;
}

/** Minutes left before the shift end when the last clock-out is earlier than the grace period allows; otherwise 0. */
export function earlyLeaveMinutes(lastOutMs: number, shift: Shift, graceMinutes: number): number {
  const early = (shift.endMs - lastOutMs) / MINUTE;
  return early > graceMinutes ? Math.round(early) : 0;
}

/** Hours worked beyond the scheduled hours count as extra only past a small threshold. */
export const EXTRA_THRESHOLD_MINUTES = 15;

/**
 * Extra minutes in a day: worked time beyond the scheduled hours. Work on a rest day or a holiday counts in full. People with
 * no schedule at all have no extra (nothing to measure against). Anything under the threshold is ignored.
 *
 * The scheduled hours already have the scheduled unpaid break taken out, but the break is only taken out of WORKED time when the
 * person actually presses Break. A break that was not taken (all of it, or part of it) is time inside the shift window, not extra:
 * someone who works the whole 4-hour window of a 3.5-hour shift (30 minutes unpaid break scheduled) and never presses Break worked
 * the window, so nothing is extra. `breakMinutes` is the break actually taken; leave it out to assume the scheduled break was taken.
 */
export function extraMinutes(input: { workedMinutes: number; shift: Shift | null; hasSchedule: boolean; holiday: boolean; breakMinutes?: number }, threshold = EXTRA_THRESHOLD_MINUTES): number {
  if (!input.hasSchedule || input.workedMinutes < threshold) return 0;
  if (input.shift === null || input.holiday) return input.workedMinutes;
  const scheduledBreak = input.shift.schedule.breakMinutes;
  const unusedBreak = input.breakMinutes === undefined ? 0 : Math.max(0, scheduledBreak - input.breakMinutes);
  const over = input.workedMinutes - (input.shift.scheduledMinutes + unusedBreak);
  return over >= threshold ? over : 0;
}

/** The weekdays (JavaScript 0 = Sunday ... 6) a person works in their OWN zone, for counting leave days. Uses the shift start mapping. */
export function workingWeekdaysInZone(schedule: ScheduleLite, personZone: string): Set<number> {
  const out = new Set<number>();
  // A reference week around the schedule's start; daylight saving only moves a shift by an hour, never a whole day, for real shifts.
  const base = schedule.effectiveFrom;
  for (let i = 0; i < 7; i++) {
    const d = addDays(base, i);
    if (!schedule.weekdays.includes(isoWeekday(d))) continue;
    const startMs = fromZonedTime(`${d}T${schedule.startTime}:00`, schedule.zone).getTime();
    out.add(new Date(parse(formatInTimeZone(startMs, personZone, "yyyy-MM-dd"))).getUTCDay());
  }
  return out;
}

const to12h = (ms: number, zone: string) => formatInTimeZone(ms, zone, "h:mm a");

/** "9:00 AM - 5:00 PM" in a zone for one shift. */
export const shiftRange = (shift: Shift, zone: string) => `${to12h(shift.startMs, zone)} - ${to12h(shift.endMs, zone)}`;

export const weekdaysLabel = (weekdays: readonly number[]): string => {
  const set = [...new Set(weekdays)].sort((a, b) => a - b);
  if (set.length === 7) return "Every day";
  if (set.join() === "1,2,3,4,5") return "Mon to Fri";
  // A run of consecutive days reads as "Tue to Sat"; anything else is listed.
  const consecutive = set.length > 2 && set.every((n, i) => i === 0 || n === set[i - 1] + 1);
  const short = (n: number) => WEEKDAYS.find((w) => w.n === n)?.short ?? "";
  return consecutive ? `${short(set[0])} to ${short(set[set.length - 1])}` : set.map(short).join(", ");
};

/**
 * One line for a schedule in the client's zone and Manila, for example
 * "Mon to Fri, 9:00 AM - 5:00 PM New York (9:00 PM - 5:00 AM Manila)". Uses the first working day in the reference week.
 */
export function describeSchedule(schedule: ScheduleLite, referenceDate: string, secondaryZone = SECONDARY_TIMEZONE): { days: string; client: string; manila: string; zone: string } {
  const d = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(referenceDate, i)).find((x) => schedule.weekdays.includes(isoWeekday(x))) ?? referenceDate;
  const startMs = fromZonedTime(`${d}T${schedule.startTime}:00`, schedule.zone).getTime();
  let endMs = fromZonedTime(`${d}T${schedule.endTime}:00`, schedule.zone).getTime();
  if (endMs <= startMs) endMs = fromZonedTime(`${addDays(d, 1)}T${schedule.endTime}:00`, schedule.zone).getTime();
  const range = (zone: string) => `${to12h(startMs, zone)} - ${to12h(endMs, zone)}`;
  return { days: weekdaysLabel(schedule.weekdays), client: range(schedule.zone), manila: range(secondaryZone), zone: schedule.zone };
}

/** The same shift on Arizona's clock, for a schedule kept in a zone that differs on that date; null when they agree. */
export function arizonaRange(schedule: ScheduleLite, referenceDate: string): string | null {
  const d = describeSchedule(schedule, referenceDate, DEFAULT_TIMEZONE);
  return d.manila === d.client ? null : d.manila;
}

type GapRow = { startTime: string; endTime: string; zone: string; weekdays: readonly number[] };

/** Further apart than this, two shifts are a night's rest and not a gap in one day's work. */
const REST_MS = 12 * 3_600_000;

/**
 * Time between shifts that is part of no shift, so it is not counted: read over the week from `from`, on Arizona's clock (each shift may be
 * kept in its own zone, and may run past midnight). Only gaps next to a shift being entered are returned, not ones already saved.
 */
export function unscheduledGaps(entered: readonly GapRow[], saved: readonly GapRow[], from: string): { from: string; to: string }[] {
  const stretches: { start: number; end: number; entered: boolean }[] = [];
  for (let i = -1; i <= 7; i += 1) {
    const date = addDays(from, i);
    for (const [rows, isEntered] of [[entered, true], [saved, false]] as const) {
      for (const r of rows) {
        if (!r.weekdays.includes(isoWeekday(date))) continue;
        const start = fromZonedTime(`${date}T${r.startTime}:00`, r.zone).getTime();
        const end = fromZonedTime(`${r.endTime > r.startTime ? date : addDays(date, 1)}T${r.endTime}:00`, r.zone).getTime();
        stretches.push({ start, end, entered: isEntered });
      }
    }
  }
  stretches.sort((a, b) => a.start - b.start);
  const clock = (ms: number) => formatInTimeZone(ms, DEFAULT_TIMEZONE, "HH:mm");
  const gaps = new Map<string, { from: string; to: string }>();
  let last: { end: number; entered: boolean } | null = null;
  for (const s of stretches) {
    if (last && s.start > last.end && s.start - last.end < REST_MS && (last.entered || s.entered)) {
      const gap = { from: clock(last.end), to: clock(s.start) };
      gaps.set(`${gap.from}-${gap.to}`, gap);
    }
    if (!last || s.end > last.end) last = s;
  }
  return [...gaps.values()];
}
