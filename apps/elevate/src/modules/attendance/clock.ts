// Pure rules for the time clock. No database and no clock: events in, state and hours out.
// Times are milliseconds since the epoch (UTC); calendar days are computed in a named time zone.

import { formatInZone } from "@/lib/time";
import type { DayBilling, DayRuleBook } from "./billing";

export type ClockType = "clock_in" | "break_start" | "break_end" | "clock_out" | "switch_client";
export type ClockState = "out" | "working" | "break";

export type ClockEventLite = {
  id?: string;
  type: ClockType;
  at: number;
  createdAtMs?: number;
  /** break_start only: 15, 30 or 60, or null/undefined for an open-ended break. */
  plannedBreakMinutes?: number | null;
  /** clock_in and switch_client: the client the time that follows belongs to (null or left out: none). */
  clientId?: string | null;
  /** clock_in and switch_client, with a client: the client's project the time belongs to (null or left out: no specific project). */
  projectId?: string | null;
};

/** What state a person is in after this event, or null when the event is not allowed in the current state. */
export function transition(state: ClockState, type: ClockType): ClockState | null {
  if (state === "out") return type === "clock_in" ? "working" : null;
  if (state === "working") return type === "break_start" ? "break" : type === "clock_out" ? "out" : type === "switch_client" ? "working" : null; // switching client keeps the session going
  return type === "break_end" ? "working" : null; // on a break: only ending it (clock-out ends the break first)
}

const byTime = (a: ClockEventLite, b: ClockEventLite) => a.at - b.at || (a.createdAtMs ?? 0) - (b.createdAtMs ?? 0) || (a.id ?? "").localeCompare(b.id ?? "");

export type Break = { startAt: number; endAt: number | null; plannedMinutes: number | null; startEventId?: string };

/** A change of client inside a session: the time from `at` on belongs to `clientId`. */
export type ClientSwitch = { at: number; clientId: string | null; projectId: string | null; eventId?: string };

export type Session = {
  startAt: number;
  endAt: number | null;
  breaks: Break[];
  /** The client the session started with (the clock-in's client), or null. */
  clientId: string | null;
  /** The project the session started with, or null. */
  projectId: string | null;
  /** Changes of client or project during the session, in time order. */
  switches: ClientSwitch[];
  startEventId?: string;
  /** The clock-out that closed the session (undefined while it is open). */
  endEventId?: string;
};

export type Replay = { state: ClockState; sessions: Session[]; invalid: ClockEventLite[] };

/** Replays events in time order. An event the state machine refuses is collected in `invalid` and skipped. */
export function replayClock(events: readonly ClockEventLite[]): Replay {
  let state: ClockState = "out";
  const sessions: Session[] = [];
  const invalid: ClockEventLite[] = [];
  for (const e of [...events].sort(byTime)) {
    const next = transition(state, e.type);
    if (next === null) {
      invalid.push(e);
      continue;
    }
    const current = sessions[sessions.length - 1];
    if (e.type === "clock_in") sessions.push({ startAt: e.at, endAt: null, breaks: [], clientId: e.clientId ?? null, projectId: e.projectId ?? null, switches: [], startEventId: e.id });
    else if (e.type === "switch_client") current.switches.push({ at: e.at, clientId: e.clientId ?? null, projectId: e.projectId ?? null, eventId: e.id });
    else if (e.type === "break_start") current.breaks.push({ startAt: e.at, endAt: null, plannedMinutes: e.plannedBreakMinutes ?? null, startEventId: e.id });
    else if (e.type === "break_end") current.breaks[current.breaks.length - 1].endAt = e.at;
    else {
      current.endAt = e.at;
      current.endEventId = e.id;
    }
    state = next;
  }
  return { state, sessions, invalid };
}

export const MINUTE = 60_000;

/** A break may run this much past its chosen length before it counts as an overbreak. */
export const OVERBREAK_GRACE_MS = MINUTE;

/** Time on breaks inside a session; an open break counts up to `until` (or the session end). */
export function breakMs(session: Session, until: number): number {
  return session.breaks.reduce((sum, b) => sum + Math.max(0, (b.endAt ?? session.endAt ?? until) - b.startAt), 0);
}

/** How far one timed break went past its chosen length (0 within the one-minute grace, and 0 for an open-ended break). */
export function overbreakOf(b: Break, until: number): number {
  if (b.plannedMinutes === null) return 0;
  const over = Math.max(0, b.endAt ?? until) - b.startAt - b.plannedMinutes * MINUTE;
  return over > OVERBREAK_GRACE_MS ? over : 0;
}

export function overbreakMs(session: Session, until: number): number {
  return session.breaks.reduce((sum, b) => sum + overbreakOf(b, session.endAt ?? until), 0);
}

/** Worked time of a session: its length minus breaks. An open session counts up to `until`. */
export function workedMs(session: Session, until: number): number {
  const end = session.endAt ?? until;
  return Math.max(0, end - session.startAt - breakMs(session, until));
}

/** Time of one stretch of a session that belongs to one client, in milliseconds. */
export type SegmentMs = { clientId: string | null; workedMs: number; breakMs: number };

/**
 * Cuts a session at each client switch and says how much of it was worked and how much was break, for each stretch. The stretches add
 * up to the whole session (the same worked and break time the session has in total). An open session counts up to `until`.
 */
export function segmentMs(session: Session, until: number): SegmentMs[] {
  const end = session.endAt ?? until;
  const cuts = session.switches.filter((c) => c.at > session.startAt && c.at < end).sort((a, b) => a.at - b.at);
  const stretches: { from: number; to: number; clientId: string | null }[] = [];
  let from = session.startAt;
  let client = session.clientId;
  for (const c of cuts) {
    stretches.push({ from, to: c.at, clientId: client });
    from = c.at;
    client = c.clientId;
  }
  stretches.push({ from, to: end, clientId: client });
  return stretches.map((st) => {
    const brk = session.breaks.reduce((sum, b) => sum + Math.max(0, Math.min(b.endAt ?? end, st.to) - Math.max(b.startAt, st.from)), 0);
    return { clientId: st.clientId, workedMs: Math.max(0, st.to - st.from - brk), breakMs: brk };
  });
}

/** One stretch of working time (no break inside it) that belonged to one client and project. */
export type WorkStretch = { from: number; to: number; clientId: string | null; projectId: string | null };

/**
 * Where a session's time went, in order: each stretch with its client and project and the exact times, with breaks cut out. An open
 * session counts up to `until`. This is what the app and the day pages show as "working for X on Y from ... to ...".
 */
export function workLog(session: Session, until: number): WorkStretch[] {
  const end = session.endAt ?? until;
  const cuts = session.switches.filter((c) => c.at > session.startAt && c.at < end).sort((a, b) => a.at - b.at);
  const parts: WorkStretch[] = [];
  let from = session.startAt;
  let client = session.clientId;
  let project = session.projectId;
  for (const c of cuts) {
    parts.push({ from, to: c.at, clientId: client, projectId: project });
    from = c.at;
    client = c.clientId;
    project = c.projectId;
  }
  parts.push({ from, to: end, clientId: client, projectId: project });
  const breaks = session.breaks.map((b) => ({ from: b.startAt, to: b.endAt ?? end })).sort((a, b) => a.from - b.from);
  const out: WorkStretch[] = [];
  for (const part of parts) {
    let cursor = part.from;
    for (const b of breaks) {
      if (b.to <= cursor || b.from >= part.to) continue;
      if (b.from > cursor) out.push({ ...part, from: cursor, to: b.from });
      cursor = Math.max(cursor, b.to);
    }
    if (cursor < part.to) out.push({ ...part, from: cursor });
  }
  return out;
}

/** Shares a whole number of minutes between parts in proportion to their milliseconds, so the parts always add up to the total. */
export function allocateMinutes(total: number, ms: readonly number[]): number[] {
  const sum = ms.reduce((a, b) => a + b, 0);
  if (sum === 0 || total === 0) return ms.map(() => 0);
  const raw = ms.map((m) => (m / sum) * total);
  const base = raw.map((r) => Math.floor(r));
  let rest = total - base.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; rest > 0 && k < order.length; k += 1, rest -= 1) base[order[k].i] += 1;
  return base;
}

/** One client's share of a day (client null: time with no client). */
export type ClientMinutes = { clientId: string | null; workedMinutes: number; breakMinutes: number };

export type BreakDetail = { startAt: number; endAt: number | null; minutes: number; plannedMinutes: number | null; overMinutes: number };
export type SessionDetail = { eventId?: string; startAt: number; endAt: number | null; workedMinutes: number; breakMinutes: number; overbreakMinutes: number; breaks: BreakDetail[]; /** Worked and break minutes for each client of the session (they add up to the session's own minutes). */ clients: ClientMinutes[] };

export type DayTotals = {
  date: string;
  sessions: number;
  workedMinutes: number;
  breakMinutes: number;
  /** Minutes past the chosen length on timed breaks. */
  overbreakMinutes: number;
  firstIn: number;
  lastOut: number | null;
  /** A session started this day has no clock-out yet. */
  open: boolean;
  /** Every clock-in to clock-out on this day, each as its own record (nothing is merged away). */
  sessionList: SessionDetail[];
  /**
   * The day's worked and break minutes by client. Empty when no time of the day has a client (people with no assignments), so a
   * per-client split exists only for people who clock in for a client. The parts add up to the day's totals.
   */
  clients: ClientMinutes[];
  /** The grace and billable rules, when they apply to this day: the totals above are then what the timesheet reads. */
  billing?: DayBilling;
};

/**
 * Groups sessions into calendar days: a session belongs to the day it STARTED in the person's own zone, so a night
 * shift stays one day. Every session stays visible in `sessionList`. An open session is flagged; it counts toward the totals
 * only when `openUntil` is given (the person's own live view counts it up to now). The nightly rebuild leaves it out.
 */
export function buildDays(events: readonly ClockEventLite[], zone: string, openUntil?: number, rules?: DayRuleBook): DayTotals[] {
  const days = new Map<string, DayTotals>();
  const sessionsOf = new Map<string, Session[]>();
  for (const s of replayClock(events).sessions) {
    const date = rules ? rules.dateOf(s.startAt) : formatInZone(s.startAt, zone, "yyyy-MM-dd");
    sessionsOf.set(date, [...(sessionsOf.get(date) ?? []), s]);
    const day = days.get(date) ?? { date, sessions: 0, workedMinutes: 0, breakMinutes: 0, overbreakMinutes: 0, firstIn: s.startAt, lastOut: null, open: false, sessionList: [], clients: [] };
    day.sessions += 1;
    day.firstIn = Math.min(day.firstIn, s.startAt);

    const counted = s.endAt !== null || openUntil !== undefined;
    const until = s.endAt ?? openUntil ?? s.startAt;
    const detail: SessionDetail = {
      eventId: s.startEventId,
      startAt: s.startAt,
      endAt: s.endAt,
      workedMinutes: counted ? Math.round(workedMs(s, until) / MINUTE) : 0,
      breakMinutes: counted ? Math.round(breakMs(s, until) / MINUTE) : 0,
      // A break that has ended is a settled fact, so its overbreak counts even while the session is still open.
      overbreakMinutes: Math.round(s.breaks.reduce((sum, b) => sum + (b.endAt !== null || counted ? overbreakOf(b, until) : 0), 0) / MINUTE),
      clients: [],
      breaks: s.breaks.map((b) => ({
        startAt: b.startAt,
        endAt: b.endAt,
        minutes: Math.round(Math.max(0, (b.endAt ?? until) - b.startAt) / MINUTE),
        plannedMinutes: b.plannedMinutes,
        overMinutes: b.endAt !== null || counted ? Math.round(overbreakOf(b, until) / MINUTE) : 0,
      })),
    };
    if (counted) {
      const parts = segmentMs(s, until);
      const worked = allocateMinutes(detail.workedMinutes, parts.map((p) => p.workedMs));
      const brk = allocateMinutes(detail.breakMinutes, parts.map((p) => p.breakMs));
      for (const [i, p] of parts.entries()) {
        const mine = detail.clients.find((c) => c.clientId === p.clientId);
        if (mine) {
          mine.workedMinutes += worked[i];
          mine.breakMinutes += brk[i];
        } else detail.clients.push({ clientId: p.clientId, workedMinutes: worked[i], breakMinutes: brk[i] });
      }
    }
    day.sessionList.push(detail);
    day.workedMinutes += detail.workedMinutes;
    day.breakMinutes += detail.breakMinutes;
    day.overbreakMinutes += detail.overbreakMinutes;
    if (s.endAt === null) day.open = true;
    else day.lastOut = Math.max(day.lastOut ?? 0, s.endAt);
    days.set(date, day);
  }
  // The day's split by client: only when some of the day's time belongs to a client.
  for (const day of days.values()) {
    const merged = new Map<string | null, ClientMinutes>();
    for (const session of day.sessionList) {
      for (const c of session.clients) {
        const have = merged.get(c.clientId);
        if (have) {
          have.workedMinutes += c.workedMinutes;
          have.breakMinutes += c.breakMinutes;
        } else merged.set(c.clientId, { ...c });
      }
    }
    day.clients = [...merged.values()].some((c) => c.clientId !== null) ? [...merged.values()] : [];
    const billing = rules?.bill(day.date, sessionsOf.get(day.date)!, openUntil);
    if (billing) {
      day.billing = billing;
      day.workedMinutes = billing.workedMinutes;
      day.breakMinutes = billing.breakMinutes;
      day.overbreakMinutes = billing.overbreakMinutes;
      day.clients = billing.clients;
      for (const session of day.sessionList) {
        for (const b of session.breaks) b.overMinutes = recordedOver(b, openUntil);
        session.overbreakMinutes = session.breaks.reduce((n, b) => n + b.overMinutes, 0);
      }
    }
  }
  return [...days.values()].sort((x, y) => x.date.localeCompare(y.date));
}

/** A finished (or still counted) break's recorded minutes over, with the 5 minute grace: whole minutes, all of them once past it. */
function recordedOver(b: BreakDetail, openUntil?: number): number {
  const end = b.endAt ?? openUntil;
  if (b.plannedMinutes === null || end === undefined) return 0;
  const over = Math.floor(end / MINUTE) - Math.floor(b.startAt / MINUTE) - b.plannedMinutes;
  return over > BREAK_GRACE_MINUTES ? over : 0;
}

export const BREAK_CHOICES = [15, 30, 60] as const;
/** A break may run this many minutes over its chosen length before it is an overbreak. */
export const BREAK_GRACE_MINUTES = 5;
export const breakLabel = (minutes: number | null) => (minutes === null ? "No time limit" : minutes === 60 ? "1 hour" : `${minutes} minutes`);

// --- Network ranges ---------------------------------------------------------------------------------

function ipv4ToInt(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

/** Accepts "1.2.3.4" or "1.2.3.0/24". */
export function isValidRange(range: string): boolean {
  const [ip, bits, ...rest] = range.trim().split("/");
  if (rest.length > 0 || ipv4ToInt(ip) === null) return false;
  return bits === undefined || (/^\d{1,2}$/.test(bits) && Number(bits) <= 32);
}

/** Whether an address is inside any allowed range. No ranges means no restriction. An unknown address is outside. */
export function ipAllowed(ip: string | null | undefined, ranges: readonly string[]): boolean {
  if (ranges.length === 0) return true;
  if (!ip) return false;
  const addr = ip.trim().toLowerCase().replace(/^::ffff:/, "");
  const value = ipv4ToInt(addr);
  if (value === null) return false; // only IPv4 ranges are supported
  return ranges.some((range) => {
    const [base, bits] = range.trim().split("/");
    const start = ipv4ToInt(base);
    if (start === null) return false;
    const length = bits === undefined ? 32 : Number(bits);
    const mask = length === 0 ? 0 : (0xffffffff << (32 - length)) >>> 0;
    return ((value & mask) >>> 0) === ((start & mask) >>> 0);
  });
}

// --- Location ---------------------------------------------------------------------------------------

/** Two decimals of a degree is about 1.1 km: coarse enough that it never shows a home address. */
export const roundCoordinate = (n: number) => Math.round(n * 100) / 100;

export const validCoordinates = (lat: number, lng: number) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

// --- Formatting -------------------------------------------------------------------------------------

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / MINUTE));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}

/** A running clock: 0:00:42 or 1:23:45. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// --- Connection and presence ------------------------------------------------------------------------

/** How often an open page tells the server "still here". */
export const HEARTBEAT_MS = 10 * MINUTE;
/** No report for this long = "possibly offline" on the lead's view (display only; nobody is clocked out). */
export const OFFLINE_AFTER_MS = 25 * MINUTE;
/** A gap this long between two reports shows the person "welcome back". */
export const WELCOME_BACK_GAP_MS = 30 * MINUTE;
/** A clocked-in person not seen for this long is reported to the lead once. */
export const QUIET_AFTER_MS = 2 * 60 * MINUTE;
/** A lead can approve a correction this far back; older ones go to HR. */
export const LEAD_CLAIM_WINDOW_MS = 7 * 24 * 60 * MINUTE;

/** The last time a clocked-in person was seen (never earlier than their session start). */
export const lastSeenOf = (lastSeenMs: number | null, sinceMs: number) => Math.max(lastSeenMs ?? 0, sinceMs);

export const isPossiblyOffline = (lastSeenMs: number | null, sinceMs: number, nowMs: number) => nowMs - lastSeenOf(lastSeenMs, sinceMs) > OFFLINE_AFTER_MS;

/** Whether a gap since the previous report is long enough to ask the person whether they are still working. */
export const needsWelcomeBack = (previousSeenMs: number | null, nowMs: number) => previousSeenMs !== null && nowMs - previousSeenMs > WELCOME_BACK_GAP_MS;

/** A correction older than 7 days when it was filed is decided by HR only. */
export const needsHrDecision = (earliestEventMs: number, filedAtMs: number) => earliestEventMs < filedAtMs - LEAD_CLAIM_WINDOW_MS;

export const EOD_EDIT_WINDOW_MS = 24 * 60 * MINUTE;
export const EOD_TEMPLATE = ["Done today:", "- ", "", "In progress:", "- ", "", "Blockers:", "- ", "", "Tomorrow:", "- "].join("\n");

/** No shift is longer than this: a session open longer is a forgotten clock-out. */
export const MAX_SESSION_MS = 16 * 3_600_000;

export const MAX_OPEN_SESSION_MS = 12 * 60 * MINUTE;

/** A finished session longer than this (clock-in to clock-out, breaks included) is almost always a forgotten clock-out. */
export const LONG_SESSION_MS = MAX_OPEN_SESSION_MS;

/** Whether any finished session in a day ran longer than {@link LONG_SESSION_MS}. Open sessions have their own flag. */
export const hasLongSession = (sessions: readonly { startAt: number; endAt: number | null }[]) =>
  sessions.some((s) => s.endAt !== null && s.endAt - s.startAt > LONG_SESSION_MS);
