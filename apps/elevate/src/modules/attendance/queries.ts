import "server-only";
import { asc, eq, sql } from "drizzle-orm";
import { ForbiddenError, authorize, can, scopeFor } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { DEFAULT_TIMEZONE, formatInZone, resolveTimeZone } from "@/lib/time";
import { holidaysInRange } from "@/modules/timeoff/request-service";
import { historicalHolidayDatesFor } from "@/modules/timeoff/service";
import { timeDownlineEmployeeIds, timeChainUserIds, reportName, todayInZone } from "@/modules/org/service";
import { teams } from "@/modules/org/schema";
import { employees } from "@/modules/people/schema";
import { EOD_EDIT_WINDOW_MS, MAX_OPEN_SESSION_MS, buildDays, isPossiblyOffline, needsHrDecision, replayClock, type ClockState, type DayTotals, type SessionDetail } from "./clock";
import { reportThreadCounts } from "@/modules/reports/queries";
import { approvedExtra, grantedByDate } from "./extra-hours";
import { computeStopLimit } from "./auto-stop-limit";
import { breakLeftToday } from "./break-left";
import { clockSourceOf } from "./clock-source";
import { approvedWindows } from "./extra-hours-service";
import { shiftNow, type SessionBilling, type ShiftNow } from "./billing";
import { loadRuleBook } from "./rule-book";
import { timeRulesFrom } from "./time-rules";
import { assignedClientsWithProjects, loadCurrentWork } from "./work-log";
import { describeSchedule, extraMinutes, hasScheduleAround, shiftOn, shiftRange, shiftsForWork, type ScheduleLite } from "./schedule";
import { nextChange, toEntry, weekChips, weekView, type DayChip, type DayHours, type ScheduleEntry, type WeekViewDay } from "./schedule-view";
import { clockRules } from "./schema";
import { loadDayChangesFor, loadEffectiveSchedules, loadSchedules, loadSchedulesFor } from "./schedule-service";
import { loadEventsBetween, loadRecentEvents, monitoringPolicyPublished, pendingClockOut, prefsFor, rulesFor } from "./service";

// Every query starts with requireUser() and authorize(). Pages wrap them in orNotFound().

type Row = Record<string, unknown>;
const list = (ids: string[]) => sql.join(ids.map((id) => sql`${id}`), sql`, `);
const DAY_MS = 86_400_000;

async function myEmployee(userId: string) {
  const [e] = await db.select({ id: employees.id }).from(employees).where(eq(employees.userId, userId)).limit(1);
  return e ?? null;
}

export type ClockStatus = {
  state: ClockState;
  /** When the current session started (ms), if there is one. */
  sessionStartMs: number | null;
  /** Break time already finished in this session (ms), and when an open break started. */
  breakDoneMs: number;
  breakStartMs: number | null;
  /** The length chosen for the break in progress (15, 30 or 60), or null for no limit. */
  breakPlannedMinutes: number | null;
  /** Minutes of today's break allowance not used yet (the picker offers only the pieces that fit). */
  breakLeftMinutes: number;
  /** The server's clock, so the browser counts from the server's time and not its own. */
  serverNowMs: number;
  idleMinutes: number | null;
  needsSelfie: boolean;
  locationOn: boolean;
  zone: string;
  /** A waiting "I stopped at ..." request: the clock-out time asked for. Other clock actions wait until it is decided or cancelled. */
  pendingClockOut: { id: string; atMs: number } | null;
  /** The end of the shift this session belongs to (or today's shift when not working), moved by any grace used; null with no schedule or on a rest day. */
  shiftEndMs: number | null;
  /** The 5 minute break grace is in force (it applies with or without a fixed shift). */
  breakGrace: boolean;
  /** The shift the grace rules apply to now; null before they start, on a day with no shift, on a holiday and on the Jibble clock. */
  shift: ShiftNow | null;
  /** Approved extra hours windows around now, so the header knows when the person is allowed to keep working. */
  extraWindows: { startMs: number; endMs: number }[];
  /** The clients the person is assigned to today. With two or more they choose one when clocking in and can switch while working. */
  clients: { id: string; name: string; allowNoProject: boolean; projects: { id: string; name: string }[] }[];
  /** The project the session is working on now (null when none). */
  currentProjectId: string | null;
  /** The client the session is working for now (null when not working, or when the session has no client). */
  currentClientId: string | null;
  /** When the clock will stop by itself (the person's hours run out), and when it starts warning. Null when not working, or on the Jibble clock. */
  stopAtMs: number | null;
  warnAtMs: number | null;
  /** Where this person's hours come from. "jibble": they clock in Jibble and ELEVATE shows the state but has no clock buttons. */
  clockSource: "elevate" | "jibble";
};

/** The signed-in person's clock: what the header widget shows. Null when they have no people record. */
export async function getClockStatus(): Promise<ClockStatus | null> {
  const user = await requireUser();
  await authorize(user, "attendance.clock", { ownerUserId: user.id });
  const me = await myEmployee(user.id);
  if (!me) return null;

  const replay = replayClock(await loadRecentEvents(db, me.id));
  const open = replay.sessions[replay.sessions.length - 1];
  const live = replay.state !== "out" && open && open.endAt === null ? open : null;
  const rules = await rulesFor(db, me.id);
  const prefs = await prefsFor(db, me.id);
  const monitoring = await monitoringPolicyPublished(db);
  const openBreak = live?.breaks.find((b) => b.endAt === null) ?? null;
  const clockSource = await clockSourceOf(db, me.id);
  const around = await currentShift(me.id, prefs.zone, replay, live?.startAt ?? null);
  return {
    state: replay.state,
    sessionStartMs: live?.startAt ?? null,
    breakDoneMs: live ? live.breaks.filter((b) => b.endAt !== null).reduce((sum, b) => sum + (b.endAt! - b.startAt), 0) : 0,
    breakStartMs: openBreak?.startAt ?? null,
    breakPlannedMinutes: openBreak?.plannedMinutes ?? null,
    breakLeftMinutes: await breakLeftToday(db, { employeeId: me.id, zone: prefs.zone, replay, defaultBreakMinutes: rules.defaultBreakMinutes, nowMs: Date.now() }),
    serverNowMs: Date.now(),
    idleMinutes: rules.idleMinutes,
    needsSelfie: rules.selfieRequired && monitoring,
    locationOn: prefs.shareLocation && monitoring,
    zone: prefs.zone,
    pendingClockOut: replay.state === "out" ? null : await pendingClockOut(db, me.id),
    shiftEndMs: clockSource === "elevate" && around.shift ? around.shift.finishMs : around.endMs,
    shift: clockSource === "elevate" ? around.shift : null,
    breakGrace: around.breakGrace,
    extraWindows: (await approvedWindows(db, me.id, Date.now() - 12 * 3_600_000, Date.now() + DAY_MS)).map((w) => ({ startMs: w.startMs, endMs: w.endMs })),
    clients: await assignedClientsWithProjects(db, me.id),
    currentProjectId: live ? (live.switches.length > 0 ? live.switches[live.switches.length - 1].projectId : live.projectId) : null,
    currentClientId: live ? (live.switches[live.switches.length - 1]?.clientId ?? live.clientId) : null,
    clockSource,
    ...(await stopTimes(me.id, replay, rules.autoStopWarnMinutes)),
  };
}

async function stopTimes(employeeId: string, replay: ReturnType<typeof replayClock>, warnMinutes: number): Promise<{ stopAtMs: number | null; warnAtMs: number | null }> {
  if (replay.state === "out") return { stopAtMs: null, warnAtMs: null };
  const limit = await computeStopLimit(db, employeeId, Date.now(), { replay });
  return limit ? { stopAtMs: limit.limitMs, warnAtMs: limit.limitMs - warnMinutes * 60_000 } : { stopAtMs: null, warnAtMs: null };
}

async function todayShiftFor(employeeId: string, zone: string): Promise<MyTime["todayShift"]> {
  if ((await clockSourceOf(db, employeeId)) === "jibble") return null;
  const replay = replayClock(await loadRecentEvents(db, employeeId));
  const open = replay.sessions.find((s) => s.endAt === null);
  const { shift } = await currentShift(employeeId, zone, replay, open?.startAt ?? null);
  if (!shift) return null;
  const rules = await rulesFor(db, employeeId);
  return { ...shift, breakLeftMinutes: await breakLeftToday(db, { employeeId, zone, replay, defaultBreakMinutes: rules.defaultBreakMinutes, nowMs: Date.now() }) };
}

/** The shift end for the day being worked, and (once the grace rules are on) what the clock shows about it. */
async function currentShift(employeeId: string, zone: string, replay: ReturnType<typeof replayClock>, sessionStartMs: number | null): Promise<{ endMs: number | null; shift: ShiftNow | null; breakGrace: boolean }> {
  const now = Date.now();
  const work = shiftsForWork(await loadEffectiveSchedules(db, employeeId), zone, sessionStartMs ?? now);
  const endMs = work.shifts.length > 0 ? work.shifts[work.shifts.length - 1].endMs : null;
  const rulesFrom = await timeRulesFrom(db);
  const breakGrace = rulesFrom !== null && work.day >= rulesFrom;
  if (!breakGrace || (await historicalHolidayDatesFor(db, employeeId, work.day, work.day)).has(work.day)) return { endMs, shift: null, breakGrace };
  const sessions = replay.sessions.filter((s) => (s.endAt ?? now) > work.startMs);
  return { endMs, shift: shiftNow({ sessions, shifts: work.shifts, nowMs: now }), breakGrace };
}

export type EvidenceItem = { id: string; mime: string; purged: boolean };

/** The screenshots attached to each of these claims. */
async function evidenceFor(ids: string[]): Promise<Map<string, EvidenceItem[]>> {
  const out = new Map<string, EvidenceItem[]>();
  if (ids.length === 0) return out;
  const rows = (await db.execute(sql`select id, correction_id, mime, purged_at from time.correction_evidence where correction_id in (${list(ids)}) order by created_at`)) as unknown as { id: string; correction_id: string; mime: string; purged_at: Date | null }[];
  for (const r of rows) out.set(r.correction_id, [...(out.get(r.correction_id) ?? []), { id: r.id, mime: r.mime, purged: r.purged_at !== null }]);
  return out;
}

/** The events (type and time) a set of changes remove, by event id: shown beside each change so a reviewer sees what goes as well as what is added. */
async function eventsByIds(ids: string[]): Promise<Map<string, { type: string; at: string }>> {
  const out = new Map<string, { type: string; at: string }>();
  if (ids.length === 0) return out;
  const rows = (await db.execute(sql`select id, type, occurred_at from time.clock_events where id in (${list(ids)})`)) as unknown as { id: string; type: string; occurred_at: string | Date }[];
  for (const r of rows) out.set(r.id, { type: r.type, at: new Date(r.occurred_at).toISOString() });
  return out;
}

export type WeekDay = DayTotals & { weekday: string };
export type CorrectionItem = {
  id: string;
  employeeId: string;
  employeeName: string;
  reason: string;
  proposed: { type: string; at: string; clientId?: string; clientName?: string | null }[];
  status: string;
  decisionNote: string | null;
  createdAt: string;
  canDecide: boolean;
  /** forgot, connection_problem, device_problem or other. */
  kind: string;
  evidence: EvidenceItem[];
  /** How many messages are on the request. */
  messageCount: number;
  /** The name of the lead or HR person who filed it for them, or null when the person filed it themselves. */
  filedBy: string | null;
  /** Distinguishes a system proposal from a request submitted by a person. */
  origin?: "human" | "jibble";
  /** What the person first asked for, when the reviewer changed the times. */
  originalProposed: { type: string; at: string }[] | null;
  /** Clock events this change removes (a lead's or HR's edit of someone's time), with their times. */
  removes: { type: string; at: string }[];
  /** Only HR can decide it: filed for the person, or older than a week when filed. */
  hrOnly: boolean;
};

/** The recorded times behind a billable day, shown on request. */
export type DayActual = { firstIn: number; lastOut: number | null; workedMinutes: number; graceMinutes: number };

export type MyTime = {
  zone: string;
  weekStart: string;
  days: { date: string; weekday: string; workedMinutes: number; breakMinutes: number; overbreakMinutes: number; sessions: number; /** What the timesheet reads (billable once the grace rules apply to the day). */ firstIn: number | null; lastOut: number | null; /** The recorded clicks, when the rules apply to the day (null otherwise). */ actual: DayActual | null; /** What each session reads, when the rules apply to the day. */ sessionTimes: SessionBilling[] | null; open: boolean; sessionList: SessionDetail[]; scheduledMinutes: number | null; extraMinutes: number; approvedExtraMinutes: number; shift: { range: string; clientRange: string; zone: string } | null; holiday: boolean }[];
  /** The shift being worked or coming up, with the break left; null when the grace rules do not apply to this person today. */
  todayShift: (ShiftNow & { breakLeftMinutes: number }) | null;
  /** Every schedule in force during the week shown. */
  schedules: ScheduleEntry[];
  weekMinutes: number;
  prefs: { shareLocation: boolean; timeZone: string | null };
  monitoringPublished: boolean;
  corrections: CorrectionItem[];
  /** End-of-day notes by the clock-in event of the session they belong to. */
  notes: Record<string, { body: string; edited: boolean }>;
  serverNowMs: number;
  noteWindowMs: number;
};

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** Monday of the week containing a date. */
export function mondayOf(date: string): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((dow + 6) % 7));
}

/** The signed-in person's week, computed straight from their clock events (so it is current, not yesterday's). */
export async function getMyTime(weekStartInput?: string): Promise<MyTime | null> {
  const user = await requireUser();
  await authorize(user, "attendance.view", { ownerUserId: user.id });
  const me = await myEmployee(user.id);
  if (!me) return null;
  const prefs = await prefsFor(db, me.id);
  const today = formatInZone(Date.now(), prefs.zone, "yyyy-MM-dd");
  const weekStart = mondayOf(weekStartInput && /^\d{4}-\d{2}-\d{2}$/.test(weekStartInput) ? weekStartInput : today);

  // A day boundary in the person's zone can sit a day either side of UTC, so look a day wide.
  const from = Date.parse(`${addDays(weekStart, -1)}T00:00:00Z`);
  const to = Date.parse(`${addDays(weekStart, 8)}T00:00:00Z`);
  const ruleBook = await loadRuleBook(db, me.id, prefs.zone, from, to);
  const byDate = new Map(buildDays(await loadEventsBetween(db, me.id, from, to), prefs.zone, Date.now(), ruleBook).map((d) => [d.date, d]));
  const WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });
  const schedules = await loadEffectiveSchedules(db, me.id);
  const holidays = new Set((await holidaysInRange(db, me.id, weekStart, addDays(weekStart, 6))).map((h) => h.date));
  const granted = grantedByDate(await approvedWindows(db, me.id, from, to), prefs.zone);
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(weekStart, i);
    const d = byDate.get(date);
    const shift = shiftOn(schedules, prefs.zone, date);
    const worked = d?.workedMinutes ?? 0;
    const holiday = holidays.has(date);
    const extra = extraMinutes({ workedMinutes: worked, breakMinutes: d?.breakMinutes ?? 0, shift, hasSchedule: hasScheduleAround(schedules, date), holiday });
    return {
      date,
      weekday: WEEKDAY.format(new Date(`${date}T00:00:00Z`)),
      workedMinutes: worked,
      breakMinutes: d?.breakMinutes ?? 0,
      overbreakMinutes: d?.overbreakMinutes ?? 0,
      sessions: d?.sessions ?? 0,
      firstIn: d?.billing ? d.billing.billableIn : (d?.firstIn ?? null),
      lastOut: d?.billing ? (d.open ? null : d.billing.billableOut) : (d?.lastOut ?? null),
      actual: d?.billing ? { firstIn: d.firstIn, lastOut: d.lastOut, workedMinutes: d.billing.actualWorkedMinutes, graceMinutes: d.billing.graceMinutes } : null,
      sessionTimes: d?.billing?.sessions ?? null,
      open: d?.open ?? false,
      sessionList: d?.sessionList ?? [],
      scheduledMinutes: shift?.scheduledMinutes ?? null,
      extraMinutes: extra,
      approvedExtraMinutes: approvedExtra(extra, granted.get(date) ?? 0).approved,
      shift: shift ? { range: shiftRange(shift, prefs.zone), clientRange: shiftRange(shift, shift.schedule.zone), zone: shift.schedule.zone } : null,
      holiday,
    };
  });
  const weekEnd = addDays(weekStart, 6);
  const inWeek = schedules.filter((x) => !x.dayChange && x.effectiveFrom <= weekEnd && (x.effectiveTo === null || x.effectiveTo >= weekStart));
  const clientNames = await scheduleClientNames([inWeek]);

  const rows = (await db.execute(sql`
    select c.id, c.employee_id, c.reason, c.proposed, c.status, c.decision_note, c.created_at, c.kind, c.origin, c.original_proposed, c.requested_by, c.void_event_ids,
           (select e2.legal_first_name || ' ' || e2.legal_last_name from core.employees e2 where e2.user_id = c.requested_by and c.requested_by <> ${user.id}) as filed_by
    from time.clock_corrections c where c.employee_id = ${me.id} order by c.created_at desc limit 20`)) as unknown as Row[];
  const evidence = await evidenceFor(rows.map((r) => String(r.id)));
  const counts = await reportThreadCounts("correction", rows.map((r) => String(r.id)));
  const removed = await eventsByIds(rows.flatMap((r) => (r.void_event_ids as string[] | null) ?? []));
  const sessionIds = days.flatMap((d) => d.sessionList.map((s) => s.eventId).filter((id): id is string => Boolean(id)));
  const noteRows = sessionIds.length === 0 ? [] : ((await db.execute(sql`select session_event_id, body, edited from time.shift_notes where employee_id = ${me.id} and session_event_id in (${list(sessionIds)})`)) as unknown as { session_event_id: string; body: string; edited: boolean }[]);
  return {
    todayShift: await todayShiftFor(me.id, prefs.zone),
    schedules: inWeek.map((x) => toEntry(x, todayInZone(), clientNames)),
    notes: Object.fromEntries(noteRows.map((n) => [n.session_event_id, { body: n.body, edited: n.edited }])),
    serverNowMs: Date.now(),
    noteWindowMs: EOD_EDIT_WINDOW_MS,
    zone: prefs.zone,
    weekStart,
    days,
    weekMinutes: days.reduce((sum, d) => sum + d.workedMinutes, 0),
    prefs: { shareLocation: prefs.shareLocation, timeZone: prefs.timeZone },
    monitoringPublished: await monitoringPolicyPublished(db),
    corrections: rows.map((r) => ({
      id: String(r.id),
      employeeId: String(r.employee_id),
      employeeName: "You",
      reason: String(r.reason),
      proposed: (r.proposed as { type: string; at: string; clientId?: string }[]).map((p) => ({ ...p, clientName: p.clientId ? (clientNames.get(p.clientId) ?? null) : null })),
      status: String(r.status),
      decisionNote: (r.decision_note as string | null) ?? null,
      createdAt: new Date(r.created_at as string | Date).toISOString(),
      canDecide: false,
      kind: String(r.kind),
      evidence: evidence.get(String(r.id)) ?? [],
      messageCount: counts.get(String(r.id)) ?? 0,
      filedBy: (r.filed_by as string | null) ?? null,
      origin: r.origin === "jibble" ? "jibble" : "human",
      originalProposed: (r.original_proposed as { type: string; at: string }[] | null) ?? null,
      removes: ((r.void_event_ids as string[] | null) ?? []).flatMap((id) => removed.get(id) ?? []),
      hrOnly: false,
    })),
  };
}

export type WorkingNowRow = { employeeId: string; name: string; team: string | null; state: "working" | "break"; sinceMs: number; outsideRange: boolean; longOpen: boolean; lastSeenMs: number | null; possiblyOffline: boolean; /** The client and project the open session is for, and since when (null when the session has no client). */ workingOn: { client: string | null; project: string | null; sinceMs: number } | null };

/** Who is clocked in right now. HR sees everyone; a Team Lead their downline. */
export async function listWorkingNow(): Promise<{ rows: WorkingNowRow[]; scope: "all" | "team" }> {
  const user = await requireUser();
  const scope = scopeFor(user, "attendance.view");
  if (scope !== "all" && scope !== "team") throw new ForbiddenError("attendance.view");
  const restrict = scope === "team" ? await timeDownlineEmployeeIds(db, user.id) : null;
  if (restrict && restrict.length === 0) return { rows: [], scope };
  const filter = restrict ? sql`and e.employee_id in (${list(restrict)})` : sql``;

  const rows = (await db.execute(sql`
    select * from (
      select distinct on (e.employee_id) e.employee_id, e.type, (extract(epoch from e.occurred_at) * 1000)::float8 as at, e.outside_allowed_range
      from time.v_clock_events e
      where e.occurred_at > now() - interval '48 hours' ${filter}
      order by e.employee_id, e.occurred_at desc, e.created_at desc
    ) last
    where last.type <> 'clock_out'`)) as unknown as { employee_id: string; type: string; at: number; outside_allowed_range: boolean }[];
  if (rows.length === 0) return { rows: [], scope };

  const people = (await db.execute(sql`
    select e.id, e.legal_first_name as first, e.legal_last_name as last, e.preferred_name as preferred, t.name as team
    from core.employees e left join core.teams t on t.id = e.team_id where e.id in (${list(rows.map((r) => r.employee_id))})`)) as unknown as { id: string; first: string; last: string; preferred: string | null; team: string | null }[];
  const byId = new Map(people.map((p) => [p.id, p]));
  const seen = (await db.execute(sql`select employee_id, (extract(epoch from last_seen_at) * 1000)::float8 as ms from time.clock_presence where employee_id in (${list(rows.map((r) => r.employee_id))})`)) as unknown as { employee_id: string; ms: number }[];
  const seenBy = new Map(seen.map((s) => [s.employee_id, Number(s.ms)]));
  const now = Date.now();
  const workingFor = await loadCurrentWork(db, rows.map((r) => r.employee_id), now);
  return {
    scope,
    rows: rows
      .map((r) => {
        const p = byId.get(r.employee_id)!;
        return {
          employeeId: r.employee_id,
          name: reportName({ first: p.first, last: p.last, preferred: p.preferred }),
          team: p.team,
          state: (r.type === "break_start" ? "break" : "working") as "working" | "break",
          sinceMs: Number(r.at),
          outsideRange: r.outside_allowed_range,
          longOpen: now - Number(r.at) > MAX_OPEN_SESSION_MS,
          lastSeenMs: seenBy.get(r.employee_id) ?? null,
          workingOn: workingFor.get(r.employee_id) ?? null,
          // Only someone actually working can be "possibly offline"; people on a break often close the page.
          possiblyOffline: r.type !== "break_start" && isPossiblyOffline(seenBy.get(r.employee_id) ?? null, Number(r.at), now),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export type FlagRow = { employeeId: string; name: string; date: string; flags: string[]; workedMinutes: number; overbreakMinutes: number; lateMinutes: number; earlyLeaveMinutes: number; extraMinutes: number };

/** Days with something worth a look in the last two weeks, from the nightly rebuild. */
export async function listFlags(): Promise<{ rows: FlagRow[]; scope: "all" | "team" }> {
  const user = await requireUser();
  const scope = scopeFor(user, "attendance.view");
  if (scope !== "all" && scope !== "team") throw new ForbiddenError("attendance.view");
  const restrict = scope === "team" ? await timeDownlineEmployeeIds(db, user.id) : null;
  if (restrict && restrict.length === 0) return { rows: [], scope };
  const filter = restrict ? sql`and d.employee_id in (${list(restrict)})` : sql``;
  const rows = (await db.execute(sql`
    select d.employee_id, d.date::text as date, d.flags, d.worked_minutes, d.overbreak_minutes, d.late_minutes, d.early_leave_minutes, d.extra_minutes, e.legal_first_name as first, e.legal_last_name as last, e.preferred_name as preferred
    from time.attendance_days d join core.employees e on e.id = d.employee_id
    where d.date >= current_date - 14 and cardinality(d.flags) > 0 ${filter}
    order by d.date desc, e.legal_last_name limit 300`)) as unknown as { employee_id: string; date: string; flags: string[]; worked_minutes: number; overbreak_minutes: number; late_minutes: number; early_leave_minutes: number; extra_minutes: number; first: string; last: string; preferred: string | null }[];
  return { scope, rows: rows.map((r) => ({ employeeId: r.employee_id, name: reportName({ first: r.first, last: r.last, preferred: r.preferred }), date: r.date, flags: r.flags, workedMinutes: r.worked_minutes, overbreakMinutes: r.overbreak_minutes, lateMinutes: r.late_minutes, earlyLeaveMinutes: r.early_leave_minutes, extraMinutes: r.extra_minutes })) };
}

/** Corrections waiting for the signed-in person to decide: their downline's (lead) or everyone's (HR). */
export async function listCorrectionQueue(): Promise<{ items: CorrectionItem[]; scope: "all" | "team" }> {
  const user = await requireUser();
  const scope = scopeFor(user, "attendance.approve_correction");
  if (scope !== "all" && scope !== "team") throw new ForbiddenError("attendance.approve_correction");
  const restrict = scope === "team" ? await timeDownlineEmployeeIds(db, user.id) : null;
  if (restrict && restrict.length === 0) return { items: [], scope };
  const filter = restrict ? sql`and c.employee_id in (${list(restrict)})` : sql``;
  const rows = (await db.execute(sql`
    select c.id, c.employee_id, c.reason, c.proposed, c.status, c.decision_note, c.created_at, c.requested_by, c.kind, c.origin, c.original_proposed, c.void_event_ids,
           (select e2.legal_first_name || ' ' || e2.legal_last_name from core.employees e2 where e2.user_id = c.requested_by and c.requested_by is distinct from e.user_id limit 1) as filed_by,
           e.user_id, e.legal_first_name as first, e.legal_last_name as last, e.preferred_name as preferred
    from time.clock_corrections c join core.employees e on e.id = c.employee_id
    where (c.status = 'pending' or c.decided_at > now() - interval '30 days') ${filter} order by (c.status = 'pending') desc, c.created_at desc limit 150`)) as unknown as Row[];

  const evidence = await evidenceFor(rows.map((r) => String(r.id)));
  const counts = await reportThreadCounts("correction", rows.map((r) => String(r.id)));
  const removed = await eventsByIds(rows.flatMap((r) => (r.void_event_ids as string[] | null) ?? []));
  // Which client a proposed clock-in or switch is for, so the reviewer sees what they approve.
  const proposedClients = [...new Set(rows.flatMap((r) => (r.proposed as { clientId?: string }[]).map((p) => p.clientId).filter((id): id is string => Boolean(id))))];
  const clientNames = new Map(proposedClients.length === 0 ? [] : ((await db.execute(sql`select id, name from core.clients where id in (${list(proposedClients)})`)) as unknown as { id: string; name: string }[]).map((c) => [c.id, c.name] as const));
  const items: CorrectionItem[] = [];
  for (const r of rows) {
    const own = r.user_id === user.id || r.requested_by === user.id;
    // A lead decides for people below them; HR may decide for anyone. Filed-for-them and older-than-a-week ones are HR only.
    const proposed = r.proposed as { type: string; at: string }[];
    const filedFor = r.origin === "jibble" || r.requested_by !== r.user_id;
    const hrOnly = filedFor || needsHrDecision(Math.min(...proposed.map((p) => Date.parse(p.at))), new Date(r.created_at as string | Date).getTime());
    const allowed = scope === "all" || (!hrOnly && (await timeChainUserIds(db, String(r.employee_id))).includes(user.id));
    items.push({
      id: String(r.id),
      employeeId: String(r.employee_id),
      employeeName: reportName({ first: String(r.first), last: String(r.last), preferred: (r.preferred as string | null) ?? null }),
      reason: String(r.reason),
      proposed: (r.proposed as { type: string; at: string; clientId?: string }[]).map((p) => ({ ...p, clientName: p.clientId ? (clientNames.get(p.clientId) ?? null) : null })),
      status: String(r.status),
      decisionNote: (r.decision_note as string | null) ?? null,
      createdAt: new Date(r.created_at as string | Date).toISOString(),
      canDecide: r.status === "pending" && !own && allowed,
      kind: String(r.kind),
      evidence: evidence.get(String(r.id)) ?? [],
      messageCount: counts.get(String(r.id)) ?? 0,
      filedBy: (r.filed_by as string | null) ?? null,
      origin: r.origin === "jibble" ? "jibble" : "human",
      originalProposed: (r.original_proposed as { type: string; at: string }[] | null) ?? null,
      removes: ((r.void_event_ids as string[] | null) ?? []).flatMap((id) => removed.get(id) ?? []),
      hrOnly,
    });
  }
  return { items, scope };
}

export type RulesRow = { teamId: string; teamName: string; allowedCidrs: string[]; selfieRequired: boolean; idleMinutes: number | null; graceMinutes: number; eodExpected: boolean; jibbleMirror: boolean; hasRow: boolean };

/** Every team with its clock rules (defaults for teams without a row). HR only. */
export async function listClockRules(): Promise<{ rows: RulesRow[]; monitoringPublished: boolean }> {
  const user = await requireUser();
  await authorize(user, "attendance.manage_rules");
  const all = await db.select({ id: teams.id, name: teams.name }).from(teams).where(sql`${teams.archivedAt} is null`).orderBy(asc(teams.name));
  const rules = await db.select().from(clockRules);
  const byTeam = new Map(rules.map((r) => [r.teamId, r]));
  return {
    monitoringPublished: await monitoringPolicyPublished(db),
    rows: all.map((t) => {
      const r = byTeam.get(t.id);
      return { teamId: t.id, teamName: t.name, allowedCidrs: r?.allowedCidrs ?? [], selfieRequired: r?.selfieRequired ?? false, idleMinutes: r ? r.idleMinutes : 30, graceMinutes: r?.graceMinutes ?? 60, eodExpected: r?.eodExpected ?? false, jibbleMirror: r?.jibbleMirror ?? false, hasRow: Boolean(r) };
    }),
  };
}

export type FilablePerson = { id: string; name: string };

/** Who the signed-in lead (their downline) or HR (everyone active) can file a correction for. */
export async function listFilablePeople(): Promise<FilablePerson[]> {
  const user = await requireUser();
  const scope = scopeFor(user, "attendance.file_for_others");
  if (scope !== "all" && scope !== "team") throw new ForbiddenError("attendance.file_for_others");
  const restrict = scope === "team" ? await timeDownlineEmployeeIds(db, user.id) : null;
  if (restrict && restrict.length === 0) return [];
  const filter = restrict ? sql`and e.id in (${list(restrict)})` : sql``;
  const rows = (await db.execute(sql`
    select e.id, e.legal_first_name as first, e.legal_last_name as last, e.preferred_name as preferred from core.employees e
    where e.archived_at is null and e.status <> 'separated' and e.user_id is distinct from ${user.id} ${filter}
    order by e.legal_last_name, e.legal_first_name limit 500`)) as unknown as { id: string; first: string; last: string; preferred: string | null }[];
  return rows.map((r) => ({ id: r.id, name: reportName({ first: r.first, last: r.last, preferred: r.preferred }) }));
}

export type NoteRow = { id: string; employeeId: string; name: string; sessionStartMs: number; body: string; edited: boolean; updatedAt: string };

/** End-of-day notes of the last 7 days: HR sees everyone, a Team Lead their downline. */
export async function listShiftNotes(): Promise<{ rows: NoteRow[]; scope: "all" | "team" }> {
  const user = await requireUser();
  const scope = scopeFor(user, "attendance.notes_view");
  if (scope !== "all" && scope !== "team") throw new ForbiddenError("attendance.notes_view");
  const restrict = scope === "team" ? await timeDownlineEmployeeIds(db, user.id) : null;
  if (restrict && restrict.length === 0) return { rows: [], scope };
  const filter = restrict ? sql`and n.employee_id in (${list(restrict)})` : sql``;
  const rows = (await db.execute(sql`
    select n.id, n.employee_id, n.body, n.edited, n.updated_at, (extract(epoch from ev.occurred_at) * 1000)::float8 as start_ms,
           e.legal_first_name as first, e.legal_last_name as last, e.preferred_name as preferred
    from time.shift_notes n
    join time.clock_events ev on ev.id = n.session_event_id
    join core.employees e on e.id = n.employee_id
    where ev.occurred_at > now() - interval '7 days' ${filter}
    order by ev.occurred_at desc limit 200`)) as unknown as { id: string; employee_id: string; body: string; edited: boolean; updated_at: string | Date; start_ms: number; first: string; last: string; preferred: string | null }[];
  return {
    scope,
    rows: rows.map((r) => ({ id: r.id, employeeId: r.employee_id, name: reportName({ first: r.first, last: r.last, preferred: r.preferred }), sessionStartMs: Number(r.start_ms), body: r.body, edited: r.edited, updatedAt: new Date(r.updated_at).toISOString() })),
  };
}

/** A client a shift can be for, with its time zone (the zone a new shift takes when HR names none). */
export type ScheduleClient = { id: string; name: string; timeZone: string };

export type ScheduleListRow = {
  employeeId: string;
  name: string;
  team: string | null;
  /** Schedules in force today or starting later. */
  entries: ScheduleEntry[];
  chips: DayChip[];
  nextChange: string | null;
  dailyCapMinutes: number | null;
  /** Hours HR set for the coming days (people with no schedule). */
  dayHours: { date: string; minutes: number }[];
};

export type ChangedDay = { date: string; shifts: { clientName: string | null; off: boolean; range: string }[]; canUndo: boolean };
export type PersonHours = { usualMinutes: number | null; defaultMinutes: number; days: DayHours[] };

/** Names of the clients the given schedules are for. */
async function scheduleClientNames(lists: Iterable<readonly ScheduleLite[]>): Promise<Map<string, string>> {
  const ids = new Set<string>();
  for (const l of lists) for (const s of l) if (s.clientId) ids.add(s.clientId);
  if (ids.size === 0) return new Map();
  const found = (await db.execute(sql`select id, name from core.clients where id in (${list([...ids])})`)) as unknown as { id: string; name: string }[];
  return new Map(found.map((c) => [c.id, c.name]));
}

type ListPerson = { id: string; first: string; last: string; preferred: string | null; team: string | null; cap: number | null };

function listRow(p: ListPerson, all: (ScheduleLite & { id: string })[], changes: (ScheduleLite & { id: string })[], names: Map<string, string>, today: string, dayHours: { date: string; minutes: number }[]): ScheduleListRow {
  return {
    employeeId: p.id,
    name: reportName({ first: p.first, last: p.last, preferred: p.preferred }),
    team: p.team,
    entries: all.map((s) => toEntry(s, today, names)).filter((e) => e.status !== "past"),
    chips: weekChips([...all, ...changes], today, names),
    nextChange: nextChange(all, today),
    dailyCapMinutes: p.cap === null ? null : Number(p.cap),
    dayHours,
  };
}

/** Everyone active with their schedules (or none). HR only. */
export async function listSchedules(): Promise<{ rows: ScheduleListRow[]; withoutSchedule: number; clients: ScheduleClient[] }> {
  const user = await requireUser();
  await authorize(user, "schedules.manage");
  const people = (await db.execute(sql`
    select e.id, e.legal_first_name as first, e.legal_last_name as last, e.preferred_name as preferred, t.name as team, e.daily_cap_minutes as cap
    from core.employees e left join core.teams t on t.id = e.team_id
    where e.archived_at is null and e.status <> 'separated' order by e.legal_last_name, e.legal_first_name limit 1000`)) as unknown as ListPerson[];
  const byPerson = await loadSchedulesFor(db, people.map((p) => p.id));
  const changesBy = await loadDayChangesFor(db, people.map((p) => p.id));
  const names = await scheduleClientNames([...byPerson.values(), ...changesBy.values()]);
  const today = todayInZone();
  const dayHoursBy = new Map<string, { date: string; minutes: number }[]>();
  for (const d of (await db.execute(sql`select employee_id, date::text as date, minutes from time.daily_hours where date between ${today}::date and (${today}::date + 14) order by date`)) as unknown as { employee_id: string; date: string; minutes: number }[]) dayHoursBy.set(d.employee_id, [...(dayHoursBy.get(d.employee_id) ?? []), { date: d.date, minutes: Number(d.minutes) }]);
  const rows = people.map((p) => listRow(p, byPerson.get(p.id) ?? [], changesBy.get(p.id) ?? [], names, today, dayHoursBy.get(p.id) ?? []));
  const clients = (await db.execute(sql`select id, name, time_zone as "timeZone" from core.clients where archived_at is null order by name limit 500`)) as unknown as ScheduleClient[];
  return { rows, withoutSchedule: rows.filter((r) => !r.entries.some((e) => e.status === "current")).length, clients };
}


export type CorrectionBatch = { batchId: string; filedBy: string; createdAt: string; waiting: number; people: number; reason: string; mine: boolean };

/** Batches of corrections that still have requests waiting, for HR (a different HR admin than the filer decides). */
export async function listCorrectionBatches(): Promise<CorrectionBatch[]> {
  const user = await requireUser();
  if (scopeFor(user, "attendance.approve_correction") !== "all") throw new ForbiddenError("attendance.approve_correction");
  const rows = (await db.execute(sql`
    select c.batch_id, c.requested_by, min(c.created_at) as created_at, count(*)::int as waiting, count(distinct c.employee_id)::int as people, min(c.reason) as reason,
           (select f.legal_first_name || ' ' || f.legal_last_name from core.employees f where f.user_id = c.requested_by limit 1) as filer
    from time.clock_corrections c where c.batch_id is not null and c.status = 'pending'
    group by c.batch_id, c.requested_by order by min(c.created_at) desc limit 20`)) as unknown as { batch_id: string; requested_by: string; created_at: string | Date; waiting: number; people: number; reason: string; filer: string | null }[];
  return rows.map((r) => ({ batchId: r.batch_id, filedBy: r.filer ?? "HR", createdAt: new Date(r.created_at).toISOString(), waiting: r.waiting, people: r.people, reason: r.reason, mine: r.requested_by === user.id }));
}

export type PersonSchedule = {
  employeeId: string;
  name: string;
  today: string;
  weekStart: string;
  week: WeekViewDay[];
  entries: ScheduleEntry[];
  /** One-day changes from a week ago on. */
  changedDays: ChangedDay[];
  /** Hours per day of the shown week, for a person with no fixed schedule; null when they have one. */
  hours: PersonHours | null;
  /** HR can change it. */
  canManage: boolean;
  /** The clients a new shift can be for (the person's assignments); empty unless HR. */
  clients: ScheduleClient[];
  /** A change takes effect on a running clock, so HR is warned. */
  clockedIn: boolean;
};

async function personSchedule(employeeId: string, name: string, week: string | undefined, canManage: boolean): Promise<PersonSchedule> {
  const schedules = await loadSchedules(db, employeeId);
  const today = todayInZone();
  const asked = week && /^\d{4}-\d{2}-\d{2}$/.test(week) && !Number.isNaN(Date.parse(`${week}T00:00:00Z`)) ? week : today;
  const weekStart = mondayOf(asked);
  const changes = (await loadDayChangesFor(db, [employeeId])).get(employeeId) ?? [];
  const names = await scheduleClientNames([schedules, changes]);
  const earliest = addDays(today, -7);
  const changedDays: ChangedDay[] = [...new Set(changes.filter((c) => c.effectiveFrom >= earliest).map((c) => c.effectiveFrom))].map((date) => ({
    date,
    shifts: changes.filter((c) => c.effectiveFrom === date).map((c) => ({ clientName: c.clientId ? (names.get(c.clientId) ?? null) : null, off: c.off === true, range: `${describeSchedule(c, date).client} (${c.zone})` })),
    canUndo: canManage,
  }));
  // Hours per day matter only to someone with no fixed schedule now or later.
  let hours: PersonHours | null = null;
  if (!schedules.some((s) => s.effectiveTo === null || s.effectiveTo >= today)) {
    const [cap] = (await db.execute(sql`select daily_cap_minutes as cap from core.employees where id = ${employeeId}`)) as unknown as { cap: number | null }[];
    const set = new Map(((await db.execute(sql`select date::text as date, minutes from time.daily_hours where employee_id = ${employeeId} and date between ${weekStart}::date and ${addDays(weekStart, 6)}::date`)) as unknown as { date: string; minutes: number }[]).map((d) => [d.date, Number(d.minutes)]));
    hours = {
      usualMinutes: cap?.cap == null ? null : Number(cap.cap),
      defaultMinutes: (await rulesFor(db, employeeId)).defaultDailyCapMinutes,
      days: Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)).map((date) => ({ date, minutes: set.get(date) ?? null })),
    };
  }
  const clients = canManage
    ? ((await db.execute(sql`
        select distinct c.id, c.name, c.time_zone as "timeZone" from core.client_assignments a join core.clients c on c.id = a.client_id
        where a.employee_id = ${employeeId} and c.archived_at is null and (a.end_date is null or a.end_date >= ${today}::date) order by c.name`)) as unknown as ScheduleClient[])
    : [];
  return {
    employeeId,
    name,
    today,
    weekStart,
    week: weekView([...schedules, ...changes], weekStart, names),
    entries: schedules.map((s) => toEntry(s, today, names)),
    changedDays,
    hours,
    canManage,
    clients: clients.map((c) => ({ id: c.id, name: c.name, timeZone: c.timeZone })),
    clockedIn: canManage && replayClock(await loadRecentEvents(db, employeeId)).state !== "out",
  };
}

/** The signed-in person's own schedules and week. Null without a people record. */
export async function getMySchedule(week?: string): Promise<PersonSchedule | null> {
  const user = await requireUser();
  await authorize(user, "schedules.view", { ownerUserId: user.id });
  const me = await myEmployee(user.id);
  if (!me) return null;
  return personSchedule(me.id, "My schedule", week, false);
}

/** One person's schedules: HR (anyone, and may change them), a lead for their team, or the person. */
export async function getPersonSchedule(employeeId: string, week?: string): Promise<PersonSchedule> {
  const user = await requireUser();
  const known = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(employeeId);
  const [p] = known
    ? ((await db.execute(sql`select id, user_id, legal_first_name as first, legal_last_name as last, preferred_name as preferred from core.employees where id = ${employeeId} and archived_at is null and status <> 'separated'`)) as unknown as { id: string; user_id: string | null; first: string; last: string; preferred: string | null }[])
    : [];
  // Someone who does not exist reads the same as someone you may not see.
  if (!p) throw new ForbiddenError("schedules.view");
  await authorize(user, "schedules.view", { ownerUserId: p.user_id ?? undefined, managerChainUserIds: await timeChainUserIds(db, p.id) });
  return personSchedule(p.id, reportName({ first: p.first, last: p.last, preferred: p.preferred }), week, scopeFor(user, "schedules.manage") !== null);
}

/** A Team Lead's view of their downline's schedules (read only). HR uses listSchedules, which can change them. */
export async function listTeamSchedules(): Promise<{ rows: ScheduleListRow[] }> {
  const user = await requireUser();
  const scope = scopeFor(user, "schedules.view");
  if (scope !== "team") throw new ForbiddenError("schedules.view");
  const ids = await timeDownlineEmployeeIds(db, user.id);
  if (ids.length === 0) return { rows: [] };
  const people = (await db.execute(sql`
    select e.id, e.legal_first_name as first, e.legal_last_name as last, e.preferred_name as preferred, t.name as team, null::int as cap
    from core.employees e left join core.teams t on t.id = e.team_id where e.id in (${list(ids)}) and e.archived_at is null and e.status <> 'separated' order by e.legal_last_name, e.legal_first_name`)) as unknown as ListPerson[];
  const byPerson = await loadSchedulesFor(db, people.map((p) => p.id));
  const changesBy = await loadDayChangesFor(db, people.map((p) => p.id));
  const names = await scheduleClientNames([...byPerson.values(), ...changesBy.values()]);
  const today = todayInZone();
  return { rows: people.map((p) => listRow(p, byPerson.get(p.id) ?? [], changesBy.get(p.id) ?? [], names, today, [])) };
}

export type LinkableCorrection = { id: string; day: string | null; status: string };

/**
 * One person's recent time corrections, for linking to a support ticket: the day and status only. The person themselves, or someone
 * who may approve their corrections; anyone else gets none (a support agent has no business in time records).
 */
export async function listCorrectionsForLink(employeeId: string, linkedId: string | null = null): Promise<LinkableCorrection[]> {
  const user = await requireUser();
  const [person] = await db.select({ userId: employees.userId }).from(employees).where(eq(employees.id, employeeId)).limit(1);
  if (!person) return [];
  const own = person.userId === user.id && can(user, "attendance.request_correction", { ownerUserId: user.id });
  if (!own && !can(user, "attendance.approve_correction", { ownerUserId: person.userId ?? undefined, managerChainUserIds: await timeChainUserIds(db, employeeId) })) return [];
  // The day is the person's own (their shift day), and an older correction already linked stays in the list.
  const [prefs] = (await db.execute(sql`select time_zone from time.clock_prefs where employee_id = ${employeeId}`)) as unknown as { time_zone: string | null }[];
  const zone = resolveTimeZone(prefs?.time_zone ?? DEFAULT_TIMEZONE);
  const rows = (await db.execute(sql`
    select id, day, status from (
      select id::text as id, to_char((proposed->0->>'at')::timestamptz at time zone ${zone}, 'YYYY-MM-DD') as day, status, created_at from time.clock_corrections
      where employee_id = ${employeeId} order by (id = ${linkedId}::uuid) desc nulls last, created_at desc limit ${linkedId ? 51 : 50}
    ) recent order by created_at desc`)) as unknown as LinkableCorrection[];
  return rows;
}
