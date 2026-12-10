// Pure rules for grace and billable timesheets (design 2026-12-07). No database and no clock.
//
// The clock events are never changed. For a day with a fixed shift these rules say what the timesheet reads:
// - time before the shift starts is not counted (unless approved extra or make-up hours cover it);
// - a start or a break within 5 minutes of grace moves the finish by the same minutes, and the timesheet still reads the scheduled times;
// - past the grace the minutes are recorded (late, overbreak); leaving before the moved finish is left early, with no grace.
// Times are compared to the whole minute, which is what people see on screen.

import { BREAK_GRACE_MINUTES, MINUTE, allocateMinutes, breakMs, segmentMs, workLog, workedMs, type Break, type ClientMinutes, type Session } from "./clock";
import { halfDayOn, shiftsOn, workDayOf, type ScheduleLite, type Shift } from "./schedule";
import { formatInZone } from "@/lib/time";

/** A clock-in this many minutes after the shift start is still on time. */
export const LATE_GRACE_MINUTES = 5;
export { BREAK_GRACE_MINUTES };

export type Window = { startMs: number; endMs: number };

export type DayBilling = {
  lateMinutes: number;
  earlyLeaveMinutes: number;
  overbreakMinutes: number;
  /** Minutes the finish moved because of a start or break within grace. */
  graceMinutes: number;
  /** What the timesheet reads. Null when nothing counted (or, for the out time, while still clocked in). */
  billableIn: number | null;
  billableOut: number | null;
  workedMinutes: number;
  breakMinutes: number;
  clients: ClientMinutes[];
  /** What each session reads, in order, keyed by its recorded start. */
  sessions: SessionBilling[];
  /** The hours the clock really recorded, before these rules. */
  actualWorkedMinutes: number;
  actualBreakMinutes: number;
};

export type SessionBilling = { startAt: number; billableIn: number | null; billableOut: number | null; workedMinutes: number };

export type DayBillingInput = {
  /** The sessions of one work day. */
  sessions: readonly Session[];
  /** That day's shifts (empty on a rest day or holiday). */
  shifts: readonly Shift[];
  /** Approved extra-hours and make-up windows. */
  windows: readonly Window[];
  /** False for the Jibble clock: hours stay as recorded; only the graces apply to the flags. */
  billable: boolean;
  /** Open sessions count up to here; left out, they are not counted. */
  until?: number;
};

const floorMinute = (ms: number) => ms - (((ms % MINUTE) + MINUTE) % MINUTE);

/** Whole minutes a timed break ran past its chosen length (0 for an open-ended break). */
export function breakOverMinutes(b: Break, until: number): number {
  if (b.plannedMinutes === null) return 0;
  return Math.max(0, (floorMinute(b.endAt ?? until) - floorMinute(b.startAt)) / MINUTE - b.plannedMinutes);
}

const forgiven = (over: number) => (over > 0 && over <= BREAK_GRACE_MINUTES ? over : 0);
const recorded = (over: number) => (over > BREAK_GRACE_MINUTES ? over : 0);

/** Whether a session reaches into a shift. A session still open counts as running on, so a day not over yet is still judged. */
const during = (s: Session, shift: Shift) => floorMinute(s.startAt) < shift.endMs && (s.endAt === null || floorMinute(s.endAt) > shift.startMs);

/** The shift a break belongs to: the last one that had started, else the first. */
const shiftOfBreak = (shifts: readonly Shift[], b: Break) => [...shifts].reverse().find((s) => s.startMs <= b.startAt) ?? shifts[0];

/** One shift as the day was worked: the sessions that count for it, when the person arrived, and how far its finish moves. */
type ShiftRead = {
  slideMs: number;
  sessions: Session[];
  /** The first moment clocked in during the shift, or null when they never were. */
  arrival: number | null;
  /** Past the grace, measured from where the person was free to start: the shift's start, or later when the shift before ran over. */
  late: boolean;
};

function readShifts(input: { sessions: readonly Session[]; shifts: readonly Shift[]; nowMs: number }): Map<number, ShiftRead> {
  const breakSlides = new Map<number, number>(input.shifts.map((s) => [s.startMs, 0]));
  for (const b of input.sessions.flatMap((s) => s.breaks)) {
    const shift = shiftOfBreak(input.shifts, b);
    if (shift) breakSlides.set(shift.startMs, breakSlides.get(shift.startMs)! + forgiven(breakOverMinutes(b, input.nowMs)) * MINUTE);
  }
  const reads = new Map<number, ShiftRead>();
  let before: Shift | null = null;
  for (const shift of [...input.shifts].sort((a, b) => a.startMs - b.startMs)) {
    // Shifts that follow each other and are worked into one another end later by the same minutes: someone still on the clock for the first
    // when the next was due to start is that much behind for the next, so its finish moves too (whether or not the clock then stopped).
    const moved: number = before && shift.startMs <= before.endMs ? reads.get(before.startMs)!.slideMs : 0;
    const through = input.sessions.some((s) => floorMinute(s.startAt) < shift.startMs && (s.endAt === null || floorMinute(s.endAt) > shift.startMs));
    const carried = through ? moved : 0;
    // A session that only ran over to the moved finish of the shift before was never at this one.
    const overrunEnds: number | null = before && moved > 0 ? before.endMs + moved : null;
    const sessions = input.sessions.filter((s) => during(s, shift) && !(overrunEnds !== null && floorMinute(s.startAt) < shift.startMs && s.endAt !== null && floorMinute(s.endAt) <= overrunEnds));
    const arrival = sessions.length > 0 ? Math.min(...sessions.map((s) => Math.max(floorMinute(s.startAt), shift.startMs))) : null;
    const behind = arrival === null ? 0 : Math.max(0, arrival - shift.startMs - carried);
    const late = behind > LATE_GRACE_MINUTES * MINUTE;
    reads.set(shift.startMs, { slideMs: breakSlides.get(shift.startMs)! + carried + (late ? 0 : behind), sessions, arrival, late });
    before = shift;
  }
  return reads;
}

/** How far each shift's finish moves (keyed by the shift's start), from a start and breaks within grace. */
export function graceSlides(input: { sessions: readonly Session[]; shifts: readonly Shift[]; nowMs: number }): Map<number, number> {
  return new Map([...readShifts(input)].map(([start, read]) => [start, read.slideMs]));
}

/** A stretch with the windows cut out of it. */
function without(from: number, to: number, windows: readonly Window[]): [number, number][] {
  let parts: [number, number][] = [[from, to]];
  for (const w of windows) {
    parts = parts.flatMap(([a, b]): [number, number][] => {
      if (w.endMs <= a || w.startMs >= b) return [[a, b]];
      return [...(w.startMs > a ? [[a, w.startMs] as [number, number]] : []), ...(w.endMs < b ? [[w.endMs, b] as [number, number]] : [])];
    });
  }
  return parts;
}

/** Waiting time that is not counted: the part of a session before the shift it was clocked in early for. */
function earlyWaiting(session: Session, shifts: readonly Shift[], slides: Map<number, number>, windows: readonly Window[]): [number, number][] {
  const at = floorMinute(session.startAt);
  if (shifts.some((s) => s.startMs <= at && at < s.endMs + slides.get(s.startMs)!)) return [];
  const next = shifts.find((s) => s.startMs > at);
  return next ? without(at, next.startMs, windows) : [];
}

export function dayBilling(input: DayBillingInput): DayBilling {
  const { shifts, windows, until } = input;
  const counted = input.sessions.filter((s) => s.endAt !== null || until !== undefined);
  const nowMs = until ?? Math.max(0, ...counted.map((s) => s.endAt ?? 0));
  const open = input.sessions.some((s) => s.endAt === null);
  const breaks = counted.flatMap((s) => s.breaks);
  const adjust = input.billable && shifts.length > 0;
  const reads = readShifts({ sessions: input.sessions, shifts, nowMs });
  const slides = new Map(shifts.map((s) => [s.startMs, adjust ? reads.get(s.startMs)!.slideMs : 0]));

  let late = 0;
  let early = 0;
  for (const shift of shifts) {
    const length = (shift.endMs - shift.startMs) / MINUTE;
    const { arrival, sessions: present, late: wasLate } = reads.get(shift.startMs)!;
    if (arrival === null) {
      if (!open) early += shift.scheduledMinutes;
      continue;
    }
    if (wasLate) late += Math.min((arrival - shift.startMs) / MINUTE, length);
    if (present.some((s) => s.endAt === null)) continue;
    const lastOut = Math.max(...present.map((s) => floorMinute(s.endAt!)));
    const finish = shift.endMs + slides.get(shift.startMs)!;
    early += Math.min(shift.scheduledMinutes, Math.max(0, (finish - lastOut) / MINUTE));
  }

  // A finished break counts even while the session it is in is still open.
  const overbreakMinutes = input.sessions
    .flatMap((s) => s.breaks)
    .filter((b) => b.endAt !== null || until !== undefined)
    .reduce((sum, b) => sum + recorded(breakOverMinutes(b, until ?? b.endAt!)), 0);
  const actualWorkedMs = counted.reduce((sum, s) => sum + workedMs(s, nowMs), 0);
  const actualWorkedMinutes = Math.round(actualWorkedMs / MINUTE);
  const actualBreakMinutes = Math.round(counted.reduce((sum, s) => sum + breakMs(s, nowMs), 0) / MINUTE);
  const base = { lateMinutes: late, earlyLeaveMinutes: early, overbreakMinutes, actualWorkedMinutes, actualBreakMinutes };

  // Which time counts, by client.
  const worked = new Map<string | null, number>();
  const broke = new Map<string | null, number>();
  const read: SessionBilling[] = [];
  for (const session of counted) {
    let from = Infinity;
    let to = -Infinity;
    let ms = 0;
    const skip = adjust ? earlyWaiting(session, shifts, slides, windows) : [];
    const rounded: Session = adjust
      ? {
          ...session,
          startAt: floorMinute(session.startAt),
          endAt: session.endAt === null ? null : floorMinute(session.endAt),
          breaks: session.breaks.map((b) => ({ ...b, startAt: floorMinute(b.startAt), endAt: b.endAt === null ? null : floorMinute(b.endAt) })),
          switches: session.switches.map((c) => ({ ...c, at: floorMinute(c.at) })),
        }
      : session;
    const end = rounded.endAt ?? (adjust ? floorMinute(nowMs) : nowMs);
    for (const stretch of workLog(rounded, end)) {
      let parts: [number, number][] = [[stretch.from, stretch.to]];
      for (const [a, b] of skip) parts = parts.flatMap(([x, y]) => without(x, y, [{ startMs: a, endMs: b }]));
      for (const [a, b] of parts) {
        if (b <= a) continue;
        worked.set(stretch.clientId, (worked.get(stretch.clientId) ?? 0) + (b - a));
        ms += b - a;
        from = Math.min(from, a);
        to = Math.max(to, b);
      }
    }
    for (const seg of segmentMs(rounded, end)) broke.set(seg.clientId, (broke.get(seg.clientId) ?? 0) + seg.breakMs);
    read.push({ startAt: session.startAt, billableIn: from === Infinity ? null : from, billableOut: session.endAt === null || to === -Infinity ? null : to, workedMinutes: Math.round(ms / MINUTE) });
  }

  let workedMinutes = Math.round([...worked.values()].reduce((a, b) => a + b, 0) / MINUTE);
  let breakMinutes = adjust
    ? breaks.reduce((sum, b) => sum + Math.max(0, (floorMinute(b.endAt ?? nowMs) - floorMinute(b.startAt)) / MINUTE - forgiven(breakOverMinutes(b, nowMs))), 0)
    : actualBreakMinutes;

  let graceMinutes = 0;
  if (adjust) {
    // A scheduled break that was not taken is time inside the shift, not extra: the day reads the scheduled hours.
    const scheduled = shifts.reduce((sum, s) => sum + s.scheduledMinutes, 0);
    const scheduledBreak = shifts.reduce((sum, s) => sum + s.schedule.breakMinutes, 0);
    const cut = Math.min(Math.max(0, scheduledBreak - breakMinutes), Math.max(0, workedMinutes - scheduled));
    workedMinutes -= cut;
    breakMinutes += cut;
    graceMinutes = [...slides.values()].reduce((a, b) => a + b, 0) / MINUTE;
    // The timesheet reads the scheduled start for a start within grace, and the finish moved back by the same minutes.
    const moveBack = new Map<SessionBilling, number>();
    for (const shift of shifts) {
      const { arrival, late: wasLate } = reads.get(shift.startMs)!;
      if (arrival === null) continue;
      const first = read.find((r) => r.billableIn === arrival);
      if (first && !wasLate) first.billableIn = shift.startMs;
      // A session worked through several shifts is moved back once, by its last shift's minutes (which include the earlier ones).
      const last = [...read].reverse().find((r) => r.billableIn !== null && r.billableIn < shift.endMs && (r.billableOut ?? 0) > shift.startMs);
      if (last) moveBack.set(last, slides.get(shift.startMs)!);
    }
    for (const [session, moved] of moveBack) if (session.billableOut) session.billableOut = Math.max(session.billableIn!, session.billableOut - moved);
  } else if (counted.length > 0) {
    for (const [i, s] of counted.entries()) read[i] = { startAt: s.startAt, billableIn: s.startAt, billableOut: s.endAt, workedMinutes: Math.round(workedMs(s, nowMs) / MINUTE) };
    workedMinutes = actualWorkedMinutes;
  }
  const ins = read.map((r) => r.billableIn).filter((t): t is number => t !== null);
  const outs = read.map((r) => r.billableOut).filter((t): t is number => t !== null);
  const billableIn = ins.length > 0 ? Math.min(...ins) : null;
  const billableOut = open || outs.length === 0 ? null : Math.max(...outs);

  const ids = [...new Set([...worked.keys(), ...broke.keys()])];
  const workedByClient = allocateMinutes(workedMinutes, ids.map((id) => worked.get(id) ?? 0));
  const breakByClient = allocateMinutes(breakMinutes, ids.map((id) => broke.get(id) ?? 0));
  const clients = ids.some((id) => id !== null) ? ids.map((clientId, i) => ({ clientId, workedMinutes: workedByClient[i], breakMinutes: breakByClient[i] })) : [];

  return { ...base, graceMinutes, billableIn, billableOut, workedMinutes, breakMinutes, clients, sessions: read };
}

/** Whether the recorded clicks say anything the timesheet times do not (to the minute), so there is something to open. */
export function actualDiffers(read: { firstIn: number | null; lastOut: number | null; workedMinutes: number }, actual: { firstIn: number; lastOut: number | null; workedMinutes: number; graceMinutes: number }): boolean {
  const minute = (ms: number | null) => (ms === null ? null : floorMinute(ms));
  return actual.graceMinutes > 0 || actual.workedMinutes !== read.workedMinutes || minute(read.firstIn) !== minute(actual.firstIn) || minute(read.lastOut) !== minute(actual.lastOut);
}

/** What `buildDays` needs to apply these rules: which day a clock-in belongs to, and what the day reads. */
export type DayRuleBook = {
  dateOf: (startMs: number) => string;
  bill: (date: string, sessions: readonly Session[], until?: number) => DayBilling | null;
};

/**
 * A half day whose half was never chosen: nobody can be late for it, and only time short of half the scheduled hours is left early.
 * `scheduledMinutes` is the whole day's.
 */
export function unchosenHalfMarks(scheduledMinutes: number, workedMinutes: number): { lateMinutes: number; earlyLeaveMinutes: number } {
  return { lateMinutes: 0, earlyLeaveMinutes: Math.max(0, Math.floor(scheduledMinutes / 2) - workedMinutes) };
}

/** The rule book for one person. Days before `rulesFrom` (or all of them when it is null) keep the earlier calculation. */
export function rulesByDay(input: { rulesFrom: string | null; schedules: readonly ScheduleLite[]; zone: string; windows: readonly Window[]; holidays: ReadonlySet<string>; billable: boolean }): DayRuleBook {
  const applies = (date: string) => input.rulesFrom !== null && date >= input.rulesFrom;
  return {
    dateOf: (startMs) => {
      const workDay = workDayOf(input.schedules, input.zone, startMs);
      return applies(workDay) ? workDay : formatInZone(startMs, input.zone, "yyyy-MM-dd");
    },
    bill: (date, sessions, until) => {
      if (!applies(date)) return null;
      const shifts = input.holidays.has(date) ? [] : shiftsOn(input.schedules, input.zone, date);
      const billed = dayBilling({ sessions, shifts, windows: input.windows, billable: input.billable, until });
      if (shifts.length === 0 || halfDayOn(input.schedules, date) !== "unknown") return billed;
      const marks = unchosenHalfMarks(shifts.reduce((sum, s) => sum + s.scheduledMinutes, 0), billed.workedMinutes);
      const open = sessions.some((s) => s.endAt === null);
      return { ...billed, lateMinutes: marks.lateMinutes, earlyLeaveMinutes: open ? 0 : marks.earlyLeaveMinutes };
    },
  };
}

/** What the clock shows about the shift being worked (or still to be worked) at a moment. */
export type ShiftNow = {
  startMs: number;
  /** The shift end moved by any grace used: where the clock stops and what leaving early is measured against. */
  finishMs: number;
  scheduledMinutes: number;
  /** Where the running timer counts from; null when not clocked in. */
  countFromMs: number | null;
  /** What the timesheet will read as the start; null when not clocked in for this shift. */
  readsFromMs: number | null;
  /** The actual clock-in; null when not clocked in for this shift. */
  clickedInMs: number | null;
  lateMinutes: number;
  slideMinutes: number;
  /** Time already counted today before this session (set by `wholeDayClock`). */
  heldMs?: number;
};

/** Shifts that follow each other with no gap, as runs in time order. */
function runsOf(shifts: readonly Shift[]): Shift[][] {
  const runs: Shift[][] = [];
  for (const shift of [...shifts].sort((a, b) => a.startMs - b.startMs)) {
    const run = runs[runs.length - 1];
    if (run && shift.startMs <= run[run.length - 1].endMs) run.push(shift);
    else runs.push([shift]);
  }
  return runs;
}

/**
 * The shift in play now: the first run of back-to-back shifts whose finish is still ahead, else the day's last. A run reads as one shift, so
 * the clock shows one start and one finish across clients. Null on a day with no shift.
 */
export function shiftNow(input: { sessions: readonly Session[]; shifts: readonly Shift[]; nowMs: number }): ShiftNow | null {
  const { sessions, shifts, nowMs } = input;
  if (shifts.length === 0) return null;
  const reads = readShifts(input);
  const slides = graceSlides(input);
  const finishOf = (s: Shift) => s.endMs + slides.get(s.startMs)!;
  const runs = runsOf(shifts);
  const run = runs.find((r) => nowMs < finishOf(r[r.length - 1])) ?? runs[runs.length - 1];
  const last = run[run.length - 1];
  // Leading shifts that are over with nobody there do not make the person late for the ones they did work.
  const attended = run.findIndex((s) => reads.get(s.startMs)!.arrival !== null || nowMs < finishOf(s));
  const members = run.slice(Math.max(0, attended));
  const shift: Shift = { ...members[0], endMs: last.endMs, scheduledMinutes: members.reduce((sum, s) => sum + s.scheduledMinutes, 0) };
  const open = sessions.find((s) => s.endAt === null) ?? null;
  const arrival = members.map((m) => reads.get(m.startMs)!.arrival).find((a) => a !== null) ?? null;
  const first = sessions.find((s) => during(s, shift));
  const onTime = !members.some((m) => reads.get(m.startMs)!.arrival !== null) || !reads.get(members.find((m) => reads.get(m.startMs)!.arrival !== null)!.startMs)!.late;
  // Late for any shift of the run counts, such as coming back after the stop for the second client.
  const worstLate = Math.max(0, ...members.map((m) => {
    const came = reads.get(m.startMs)!;
    return came.late ? Math.round((came.arrival! - m.startMs) / MINUTE) : 0;
  }));
  return {
    startMs: shift.startMs,
    finishMs: finishOf(last),
    scheduledMinutes: shift.scheduledMinutes,
    countFromMs: open && first ? Math.max(floorMinute(open.startAt), shift.startMs) : null,
    readsFromMs: first ? (onTime ? shift.startMs : arrival) : null,
    clickedInMs: first?.startAt ?? null,
    lateMinutes: worstLate,
    slideMinutes: slides.get(last.startMs)! / MINUTE,
  };
}

/**
 * What the big timer counts: the whole day, not only the shift or the session running now. The time already counted today is added by
 * moving the start of the count back by it, which every reader of these fields (the web header and the installed Tracker App) understands.
 * `sessions` are the day's sessions.
 */
export function wholeDayClock(input: { sessions: readonly Session[]; shifts: readonly Shift[]; windows: readonly Window[]; nowMs: number }): { sessionStartMs: number | null; shift: ShiftNow | null } {
  const { sessions, shifts, windows, nowMs } = input;
  const shift = shiftNow({ sessions, shifts, nowMs });
  const open = sessions.find((s) => s.endAt === null);
  if (!open) return { sessionStartMs: null, shift };
  const closed = sessions.filter((s) => s.endAt !== null);
  const earlierMs = dayBilling({ sessions: closed, shifts, windows, billable: true }).sessions.reduce((sum, s) => sum + s.workedMinutes, 0) * MINUTE;
  if (!shift) return { sessionStartMs: open.startAt - earlierMs, shift };
  // Where this session starts to count: its own start inside a shift, else the next shift it was clocked in ahead of.
  const slides = graceSlides({ sessions, shifts, nowMs });
  const at = floorMinute(open.startAt);
  const inShift = shifts.some((s) => s.startMs <= at && at < s.endMs + slides.get(s.startMs)!);
  const countsFrom = inShift ? at : (shifts.find((s) => s.startMs > at)?.startMs ?? at);
  // Approved time this session worked ahead of that shift is counted too.
  const aheadMs = windows.reduce((n, w) => n + Math.max(0, Math.min(countsFrom, nowMs, w.endMs) - Math.max(at, w.startMs)), 0);
  // The timer is capped at the scheduled hours, so approved hours already worked outside the shifts are added to that cap.
  const asWindows = shifts.map((s) => ({ startMs: s.startMs, endMs: s.endMs }));
  const approvedMs = closed
    .flatMap((s) => without(s.startAt, s.endAt!, asWindows))
    .reduce((sum, [from, to]) => sum + windows.reduce((n, w) => n + Math.max(0, Math.min(to, w.endMs) - Math.max(from, w.startMs)), 0), 0);
  const scheduledMinutes = shifts.reduce((sum, s) => sum + s.scheduledMinutes, 0) + Math.round((approvedMs + aheadMs) / MINUTE);
  return { sessionStartMs: open.startAt - earlierMs, shift: { ...shift, startMs: countsFrom, countFromMs: countsFrom - earlierMs - aheadMs, scheduledMinutes, heldMs: earlierMs } };
}

/** When the shift for the client being worked ends and which client's shift follows it today; null when none follows. */
export type Handover = { endsMs: number; clientId: string; nextClientId: string; nextStartsMs: number };

export function handoverAfter(shifts: readonly Shift[], clientId: string | null, nowMs: number): Handover | null {
  if (clientId === null) return null;
  const mine = shifts.filter((s) => s.schedule.clientId === clientId).sort((a, b) => a.startMs - b.startMs);
  // The shift being worked, else the one coming up, else the last one.
  const current = mine.find((s) => s.startMs <= nowMs && nowMs < s.endMs) ?? mine.find((s) => nowMs < s.endMs) ?? mine[mine.length - 1];
  if (!current) return null;
  const next = [...shifts].sort((a, b) => a.startMs - b.startMs).find((s) => s.schedule.clientId && s.schedule.clientId !== clientId && s.startMs >= current.endMs);
  return next ? { endsMs: current.endMs, clientId, nextClientId: next.schedule.clientId!, nextStartsMs: next.startMs } : null;
}
