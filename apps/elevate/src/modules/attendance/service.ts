import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { allowRequest, clientIp } from "@/lib/rate-limit";
import { ActionFailure } from "@/lib/run-action";
import { formatInZone, resolveTimeZone } from "@/lib/time";
import { writeAudit } from "@/modules/audit/write";
import { BUCKETS, getDocumentStorage } from "@/modules/documents/storage";
import { hrUserIds, notify } from "@/modules/notifications/service";
import { authorize, can, type AuthzUser } from "@/lib/authz";
import { timeChainUserIds, reportName } from "@/modules/org/service";
import { selfTestEmails } from "@/modules/jibble/client";
import { trackerReplacesJibble } from "@/modules/jibble/applies";
import { enqueueMirror, kickMirror } from "@/modules/jibble/enqueue";
import { isJibbleRetired } from "@/modules/jibble/retirement";
import { isSelfTestEmail } from "@/modules/jibble/mirror-rules";
import { clientProjects, employees } from "@/modules/people/schema";
import { projectOpenTo, projectRequired } from "./project-access";
import { MAX_SESSION_MS, MINUTE, breakLabel, ipAllowed, replayClock, roundCoordinate, transition, validCoordinates, type ClockEventLite, type ClockState, type ClockType, type Replay } from "./clock";
import { computeStopLimit, requestAutoStop } from "./auto-stop-limit";
import { BREAK_GRACE_MINUTES, breakOverMinutes } from "./billing";
import { approvedWindows } from "./extra-hours-service";
import { approvedMakeupWindows } from "./makeup-service";
import { shiftsForWork, workDayOf } from "./schedule";
import { loadEffectiveSchedules } from "./schedule-service";
import { timeRulesFrom } from "./time-rules";
import { refreshAfterClock } from "./refresh";
import { lastScheduleChangeMs } from "./schedule-service";
import { breaksToday } from "./break-left";
import { clockSourceOf } from "./clock-source";
import { assignedClients } from "./extra-hours-service";
import { clockEvents, clockPrefs, clockRules, clockSelfies, correctionEvidence, overbreakNotices } from "./schema";

// Server-only helpers for the time clock (not server actions, so they may take the acting user or a transaction).
// Callers authorize first (CLAUDE.md rule 4).

type Executor = Pick<typeof db, "execute" | "insert" | "select" | "update" | "delete">;

export const SELFIE_MAX_BYTES = 1_500_000;
export const SELFIE_KEEP_DAYS = 30;

/** One person's clock writes happen one at a time, so two clicks can never both pass a state check. */
export async function lockEmployeeClock(tx: Executor, employeeId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`clock:${employeeId}`}))`);
}

/** The most recent events for one person (enough to know the current state), oldest first. */
export async function loadRecentEvents(executor: Executor, employeeId: string, limit = 60): Promise<ClockEventLite[]> {
  const rows = (await executor.execute(sql`
    select id, type, (extract(epoch from occurred_at) * 1000)::float8 as at, (extract(epoch from created_at) * 1000)::float8 as created_ms, planned_break_minutes as planned, break_piece_minutes as piece, client_id, project_id
    from time.v_clock_events where employee_id = ${employeeId} order by occurred_at desc, created_at desc limit ${limit}`)) as unknown as {
    id: string; type: ClockType; at: number; created_ms: number; planned: number | null; piece: number | null; client_id: string | null; project_id: string | null;
  }[];
  return rows.reverse().map((r) => ({ id: r.id, type: r.type, at: Number(r.at), createdAtMs: Number(r.created_ms), plannedBreakMinutes: r.planned, breakPieceMinutes: r.piece, clientId: r.client_id, projectId: r.project_id }));
}

/** Every event between two instants (inclusive), for timesheets and rebuilding days. */
export async function loadEventsBetween(executor: Executor, employeeId: string, fromMs: number, toMs: number): Promise<ClockEventLite[]> {
  const rows = (await executor.execute(sql`
    select id, type, (extract(epoch from occurred_at) * 1000)::float8 as at, (extract(epoch from created_at) * 1000)::float8 as created_ms, planned_break_minutes as planned, break_piece_minutes as piece, client_id, project_id
    from time.v_clock_events
    where employee_id = ${employeeId} and occurred_at >= to_timestamp(${fromMs / 1000}) and occurred_at <= to_timestamp(${toMs / 1000})
    order by occurred_at, created_at`)) as unknown as { id: string; type: ClockType; at: number; created_ms: number; planned: number | null; piece: number | null; client_id: string | null; project_id: string | null }[];
  return rows.map((r) => ({ id: r.id, type: r.type, at: Number(r.at), createdAtMs: Number(r.created_ms), plannedBreakMinutes: r.planned, breakPieceMinutes: r.piece, clientId: r.client_id, projectId: r.project_id }));
}

export type EffectiveRules = { allowedCidrs: string[]; selfieRequired: boolean; idleMinutes: number | null; graceMinutes: number; eodExpected: boolean; jibbleMirror: boolean; lateGraceMinutes: number; maxExtraMinutesPerDay: number; maxDayMinutes: number; defaultDailyCapMinutes: number; defaultBreakMinutes: number; autoStopWarnMinutes: number };
export const DEFAULT_RULES: EffectiveRules = { allowedCidrs: [], selfieRequired: false, idleMinutes: 30, graceMinutes: 60, eodExpected: false, jibbleMirror: false, lateGraceMinutes: 10, maxExtraMinutesPerDay: 240, maxDayMinutes: 720, defaultDailyCapMinutes: 480, defaultBreakMinutes: 60, autoStopWarnMinutes: 10 };

/** The rules of the person's team (or the defaults when the team has none). */
export async function rulesFor(executor: Executor, employeeId: string): Promise<EffectiveRules> {
  const [row] = await executor
    .select({ allowedCidrs: clockRules.allowedCidrs, selfieRequired: clockRules.selfieRequired, idleMinutes: clockRules.idleMinutes, graceMinutes: clockRules.graceMinutes, eodExpected: clockRules.eodExpected, jibbleMirror: clockRules.jibbleMirror, lateGraceMinutes: clockRules.lateGraceMinutes, maxExtraMinutesPerDay: clockRules.maxExtraMinutesPerDay, maxDayMinutes: clockRules.maxDayMinutes, defaultDailyCapMinutes: clockRules.defaultDailyCapMinutes, defaultBreakMinutes: clockRules.defaultBreakMinutes, autoStopWarnMinutes: clockRules.autoStopWarnMinutes })
    .from(employees)
    .innerJoin(clockRules, eq(clockRules.teamId, employees.teamId))
    .where(eq(employees.id, employeeId))
    .limit(1);
  if (!row) return DEFAULT_RULES;
  // A person Jibble is turned off for, or whose work computer runs the ELEVATE Tracker App, is not also run in Jibble (see jibble/applies.ts).
  return row.jibbleMirror && ((await isJibbleRetired(executor, employeeId)) || (await trackerReplacesJibble(executor, employeeId))) ? { ...row, jibbleMirror: false } : row;
}

export async function prefsFor(executor: Executor, employeeId: string): Promise<{ shareLocation: boolean; timeZone: string | null; zone: string }> {
  const [p] = await executor.select().from(clockPrefs).where(eq(clockPrefs.employeeId, employeeId)).limit(1);
  return { shareLocation: p?.shareLocation ?? false, timeZone: p?.timeZone ?? null, zone: resolveTimeZone(p?.timeZone) };
}

/** Location and selfie capture are monitoring: they are only available once the monitoring policy is published. */
export async function monitoringPolicyPublished(executor: Executor): Promise<boolean> {
  const [row] = (await executor.execute(sql`
    select 1 as ok from docs.policies p join docs.policy_versions v on v.policy_id = p.id
    where p.kind = 'monitoring' and p.archived_at is null and v.status = 'published' limit 1`)) as unknown as { ok: number }[];
  return Boolean(row);
}

/** Whether the person has approved full-day leave covering this calendar day. */
export async function onFullDayLeave(executor: Executor, employeeId: string, date: string): Promise<boolean> {
  const [row] = (await executor.execute(sql`
    select 1 as ok from time.leave_requests
    where employee_id = ${employeeId} and status = 'approved' and not half_day and start_date <= ${date}::date and end_date >= ${date}::date limit 1`)) as unknown as { ok: number }[];
  return Boolean(row);
}

export type ClockPerson = { id: string; userId: string };

export async function personForUser(executor: Executor, userId: string): Promise<ClockPerson> {
  const [e] = await executor
    .select({ id: employees.id })
    .from(employees)
    .where(and(eq(employees.userId, userId), isNull(employees.archivedAt), sql`${employees.status} <> 'separated'`))
    .limit(1);
  if (!e) throw new ActionFailure("Your people record is not set up yet. Ask HR.");
  return { id: e.id, userId };
}

const REFUSALS: Record<string, string> = {
  "working:clock_in": "You are already clocked in.",
  "break:clock_in": "You are already clocked in, on a break.",
  "out:break_start": "Clock in before starting a break.",
  "out:break_end": "You are not on a break.",
  "out:clock_out": "You are not clocked in.",
  "working:break_end": "You are not on a break.",
  "break:break_start": "You are already on a break.",
  "out:switch_client": "Clock in before switching client.",
  "break:switch_client": "End your break before switching client.",
};

/** A short selfie path, owned by the person: selfies/<employeeId>/<uuid>.jpg */
export const selfiePath = (employeeId: string) => `selfies/${employeeId}/${randomUUID()}.jpg`;
const isOwnSelfie = (employeeId: string, path: string) => path.startsWith(`selfies/${employeeId}/`) && /^[0-9a-f-]{36}.jpg$/.test(path.slice(`selfies/${employeeId}/`.length));

export async function checkSelfie(employeeId: string, path: string): Promise<void> {
  if (!isOwnSelfie(employeeId, path)) throw new ActionFailure("That selfie is not valid. Take it again.");
  const bytes = await getDocumentStorage().read(BUCKETS.employee, path);
  const isJpeg = bytes !== null && bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!bytes || !isJpeg || bytes.length > SELFIE_MAX_BYTES) {
    await getDocumentStorage().remove(BUCKETS.employee, [path]).catch(() => undefined);
    throw new ActionFailure("The selfie could not be used. Take it again.");
  }
}

export type ClockInput = { latitude?: number; longitude?: number; selfiePath?: string; /** break_start only: 15, 30 or 60. */ breakMinutes?: 15 | 30 | 60; /** clock_in and switch_client: the client the time belongs to. */ clientId?: string; /** clock_in and switch_client: a project of that client. With a project and no clientId, the project's own client is used. */ projectId?: string; /** Where the action came from; recorded in the audit row only (the event source stays 'web'). */ via?: "web" | "tracker_app" };
export type ClockResult = {
  state: ClockState;
  at: string;
  outsideAllowedRange: boolean;
  /** On a clock-out: the clock-in event of the session that just ended, so an end-of-day note can attach to it. */
  sessionId: string | null;
  /** On a clock-in well ahead of the shift: that the time until then is not counted. */
  notice?: string;
};

/** A clock-in this long before the shift is told that the wait is not counted. */
const EARLY_NOTICE_MS = 15 * MINUTE;

/**
 * Records one clock event for the signed-in person. The time is the database clock and the IP comes from the request;
 * nothing the browser sends can change either. Everything is checked inside the person's lock.
 */
export async function performClock(actor: { id: string; email: string }, type: ClockType, input: ClockInput, system?: { nowMs: number }): Promise<ClockResult> {
  const person = await personForUser(db, actor.id);
  if ((await clockSourceOf(db, person.id)) === "jibble") throw new ActionFailure("You clock in Jibble. ELEVATE reads your hours from there, so the ELEVATE clock is not used.");
  // `system` is the clock stopping by itself (auto-stop): the events carry source 'auto_stop' and the moment the limit was reached.
  if (!system && !(await allowRequest("clock", person.id))) throw new ActionFailure("Too many clock actions. Wait a minute and try again.");
  const rawIp = system ? "unknown" : await clientIp();
  const ip = rawIp === "unknown" ? null : rawIp.slice(0, 64);

  let mirrored = 0;
  let mirroredEmployeeId: string | undefined;
  const result = await db.transaction(async (tx) => {
    await lockEmployeeClock(tx, person.id);
    const recent = await loadRecentEvents(tx, person.id);
    const replay = replayClock(recent);
    // Auto-stop decides inside the person's lock: the limit and the moment it was reached are worked out from the events as they are now, so a
    // clock-out and a new clock-in that happened since the check cannot be stepped on. Not due (or nothing to stop) means nothing is written.
    let stampMs = 0;
    if (system) {
      const due = await computeStopLimit(tx, person.id, system.nowMs, { replay });
      if (!due || due.limitMs > system.nowMs) throw new ActionFailure("Their hours are not used up yet.");
      const lastEventAt = recent.length > 0 ? Math.max(...recent.map((e) => e.at)) : 0;
      // Never before the last event, and strictly after it: events written by the real clock carry microseconds, so a stamp equal to the
      // last event's millisecond could sort just before it and leave the person looking clocked in (and stopped again by every sweep).
      // Nor before the last schedule change: when HR removes or shortens the shift someone is working, the time already worked stands.
      stampMs = Math.min(system.nowMs, Math.max(lastEventAt + 1, system.nowMs - due.overrunMs, await lastScheduleChangeMs(tx, person.id)));
    }
    const prefs = await prefsFor(tx, person.id);
    const rules = await rulesFor(tx, person.id);
    const monitoring = await monitoringPolicyPublished(tx);

    // Ending a break and the shift together: a clock-out while on a break first ends the break.
    const endsBreakToo = type === "clock_out" && replay.state === "break";
    if (!endsBreakToo && transition(replay.state, type) === null) {
      throw new ActionFailure(REFUSALS[`${replay.state}:${type}`] ?? "That is not possible right now.");
    }

    if (!system && replay.state !== "out" && (await pendingClockOut(tx, person.id))) {
      throw new ActionFailure("Your clock-out request is waiting for approval. Cancel it first if you are still working.");
    }

    // Breaks are a limited daily allowance taken in 15, 30 or 60 minute pieces; no open-ended breaks (strict time rules, 2026-11-24).
    let breakAllowed: number | null = null;
    if (type === "break_start") {
      if (input.breakMinutes === undefined) throw new ActionFailure("Choose 15, 30 or 60 minutes for your break.");
      const startsAt = await waitingForShift(tx, person.id, prefs.zone, replay, Date.now());
      if (startsAt !== null) throw new ActionFailure(`Your shift starts at ${formatInZone(startsAt, prefs.zone, "h:mm a")}. Breaks can be taken from then.`);
      const today = await breaksToday(tx, { employeeId: person.id, zone: prefs.zone, replay, defaultBreakMinutes: rules.defaultBreakMinutes, nowMs: Date.now() });
      if (today.leftMinutes <= 0) throw new ActionFailure("You have no break time left today.");
      // A break of this length that was ended early is finished first: only its unused minutes are given.
      const choice = today.choices.find((c) => c.minutes === input.breakMinutes);
      if (!choice) throw new ActionFailure(`You only have ${today.leftMinutes} minutes of break left today.`);
      breakAllowed = choice.allowedMinutes;
    }

    if (type === "clock_in") {
      // A clock-in just before midnight for a shift just after it belongs to that shift's day.
      const today = workDayOf(await loadEffectiveSchedules(tx, person.id), prefs.zone, Date.now());
      if (await onFullDayLeave(tx, person.id, today)) throw new ActionFailure("You are on approved leave today, so you cannot clock in.");
      if (rules.selfieRequired && monitoring) {
        if (!input.selfiePath) throw new ActionFailure("Your team requires a selfie to clock in.");
        await checkSelfie(person.id, input.selfiePath);
      }
    }

    // Who the time belongs to. A person with one client needs no choice (it is filled in); with several they pick, and only a client they are
    // assigned to is accepted. A person with no assignments has no client. Switching needs a client that is not the current one.
    let clientId: string | null = null;
    let projectId: string | null = null;
    if (type === "clock_in" || type === "switch_client") {
      const assigned = await assignedClients(tx, person.id);
      let picked = input.clientId ?? null;
      if (input.projectId) {
        const [proj] = await tx.select({ id: clientProjects.id, clientId: clientProjects.clientId, archivedAt: clientProjects.archivedAt }).from(clientProjects).where(eq(clientProjects.id, input.projectId)).limit(1);
        if (!proj || proj.archivedAt || !(await projectOpenTo(tx, proj.id, person.id))) throw new ActionFailure("That project is not available.");
        if (picked !== null && proj.clientId !== picked) throw new ActionFailure("That project does not belong to that client.");
        picked = proj.clientId;
        projectId = proj.id;
      }
      if (picked !== null && !assigned.some((c) => c.id === picked)) throw new ActionFailure("You are not assigned to that client.");
      if (type === "switch_client") {
        if (picked === null) throw new ActionFailure("Choose the client you are switching to.");
        const current = replay.sessions[replay.sessions.length - 1];
        const last = current?.switches[current.switches.length - 1];
        const nowClient = current ? (last ? last.clientId : current.clientId) : null;
        const nowProject = current ? (last ? last.projectId : current.projectId) : null;
        if (picked === nowClient && projectId === nowProject) throw new ActionFailure(projectId ? "You are already working on that project." : "You are already working for that client.");
      } else if (picked === null && assigned.length > 1) throw new ActionFailure("Choose the client you are working for.");
      clientId = picked ?? (assigned.length === 1 ? assigned[0].id : null);
      if (clientId !== null && projectId === null && (await projectRequired(tx, clientId, person.id))) throw new ActionFailure("Choose a project for this client.");
    }

    // Strict time: starting work, or switching to a client, needs hours left (the schedule, the client's allotted hours, the daily cap, or
    // approved extra or make-up hours). Otherwise the clock would stop the moment it started.
    if (type === "clock_in" || type === "switch_client") {
      const limit = await computeStopLimit(tx, person.id, Date.now(), { replay, clientId });
      if (limit && limit.limitMs <= Date.now()) {
        throw new ActionFailure(
          type === "switch_client"
            ? "You have no hours left for that client today. Ask your lead about extra hours if you need to keep working."
            : "You have no hours left for today. If you need to work, ask your lead for extra hours or make-up hours first.",
        );
      }
    }

    const location =
      type === "clock_in" && prefs.shareLocation && monitoring && input.latitude !== undefined && input.longitude !== undefined && validCoordinates(input.latitude, input.longitude)
        ? { lat: String(roundCoordinate(input.latitude)), lng: String(roundCoordinate(input.longitude)) }
        : null;
    const outsideAllowedRange = !ipAllowed(ip, rules.allowedCidrs);

    const types: ClockType[] = endsBreakToo ? ["break_end", "clock_out"] : [type];
    let last: { id: string; occurredAt: Date } | undefined;
    const inserted: { id: string; type: ClockType }[] = [];
    let breakEndedAt: number | null = null;
    for (const [position, t] of types.entries()) {
      [last] = await tx
        .insert(clockEvents)
        .values({
          employeeId: person.id,
          type: t,
          occurredAt: system ? new Date(stampMs + position) : (sql`clock_timestamp()` as unknown as Date), // the real moment, so the two events of a clock-out stay in order
          source: system ? "auto_stop" : "web",
          ip,
          outsideAllowedRange,
          plannedBreakMinutes: t === "break_start" ? breakAllowed : null,
          breakPieceMinutes: t === "break_start" ? (input.breakMinutes ?? null) : null,
          approxLat: t === type && location ? location.lat : null,
          approxLng: t === type && location ? location.lng : null,
          createdBy: actor.id,
          clientId: t === type ? clientId : null,
          projectId: t === type ? projectId : null,
        })
        .returning({ id: clockEvents.id, occurredAt: clockEvents.occurredAt });
      inserted.push({ id: last!.id, type: t });
      if (t === "break_end") breakEndedAt = last!.occurredAt.getTime();
    }

    // A timed break that ran past its length is reported to the lead (once) when it ends.
    const openBreak = replay.sessions[replay.sessions.length - 1]?.breaks.find((b) => b.endAt === null);
    if (breakEndedAt !== null && openBreak?.startEventId && openBreak.plannedMinutes !== null) {
      const over = breakOverMinutes({ ...openBreak, endAt: breakEndedAt }, breakEndedAt);
      if (over > BREAK_GRACE_MINUTES) await notifyOverbreak(tx, person.id, openBreak.startEventId, over * MINUTE, openBreak.pieceMinutes ?? openBreak.plannedMinutes);
    }

    if (type === "clock_in" && input.selfiePath && rules.selfieRequired && monitoring && last) {
      await tx.insert(clockSelfies).values({ eventId: last.id, employeeId: person.id, storagePath: input.selfiePath });
    }
    await writeAudit({ actor, action: `clock.${type}`, targetType: "employee", targetId: person.id, metadata: { outsideAllowedRange, withLocation: Boolean(location), withSelfie: Boolean(input.selfiePath && rules.selfieRequired), withProject: Boolean(projectId), via: system ? "auto_stop" : (input.via ?? "web") } }, tx);
    if (type === "clock_in") await touchPresence(tx, person.id);
    // Jibble screenshots: queued in this same transaction when the team uses Jibble and monitoring is published (never blocks the clock).
    // A person listed in JIBBLE_SELF_TEST_EMAILS is testing the link on their own account: allowed without the policy and team switch.
    // Someone Jibble is turned off for is never mirrored, not even for a self-test.
    const selfTest = isSelfTestEmail(actor.email, selfTestEmails()) && !(await isJibbleRetired(tx, person.id));
    mirrored = await enqueueMirror(tx, { employeeId: person.id, events: inserted, allowed: (monitoring && rules.jibbleMirror) || selfTest });
    mirroredEmployeeId = person.id;

    // Clocked in long before the shift: say so now, not after the hours are missing.
    let notice: string | undefined;
    if (type === "clock_in" && !system) {
      const startsAt = await waitingForShift(tx, person.id, prefs.zone, replayClock(await loadRecentEvents(tx, person.id)), Date.now());
      if (startsAt !== null && startsAt - Date.now() > EARLY_NOTICE_MS) notice = `Your shift starts at ${formatInZone(startsAt, prefs.zone, "h:mm a")}. Time before then is not counted.`;
    }

    return {
      notice,
      state: transition(endsBreakToo ? "working" : replay.state, endsBreakToo ? "clock_out" : type)!,
      at: last!.occurredAt.toISOString(),
      outsideAllowedRange,
      sessionId: type === "clock_out" ? (replay.sessions[replay.sessions.length - 1]?.startEventId ?? null) : null,
    };
  });
  if (mirrored > 0) await kickMirror(mirroredEmployeeId);
  // Hours review reads the rebuilt days: bring this person's up to date (web, Tracker App and automatic clock-outs all come through here).
  await refreshAfterClock(person.id);
  // The limit can change when work starts or resumes or the client changes: ask for a stop at the new limit (replaces any older request).
  if (!system && (type === "clock_in" || type === "break_end" || type === "switch_client")) await requestAutoStop(person.id);
  return result;
}

/**
 * When the person is clocked in ahead of their shift: the moment it starts (their time before it is not counted and has no breaks).
 * Null once it has started, on days without the grace rules, or when approved extra or make-up hours cover now.
 */
export async function waitingForShift(executor: Executor, employeeId: string, zone: string, replay: Replay, nowMs: number): Promise<number | null> {
  const open = replay.sessions[replay.sessions.length - 1];
  const work = shiftsForWork(await loadEffectiveSchedules(executor, employeeId), zone, open && open.endAt === null ? open.startAt : nowMs);
  const rulesFrom = await timeRulesFrom(executor);
  // The shift being waited for: the first one not over yet (the second shift of a split day counts too).
  const next = work.shifts.find((s) => s.endMs > nowMs);
  if (rulesFrom === null || work.day < rulesFrom || !next || nowMs >= next.startMs) return null;
  const windows = [...(await approvedWindows(executor, employeeId, nowMs, nowMs + MINUTE)), ...(await approvedMakeupWindows(executor, employeeId, nowMs, nowMs + MINUTE))];
  return windows.some((w) => w.startMs <= nowMs && w.endMs > nowMs) ? null : next.startMs;
}

/**
 * Tells the person's lead (HR when nobody is above them) that a timed break ran over. Once per break: the first caller
 * (the person ending the break, or the alert job while it is still running) wins.
 */
export async function notifyOverbreak(tx: Executor, employeeId: string, startEventId: string, overMs: number, plannedMinutes: number): Promise<boolean> {
  const minutes = Math.max(1, Math.round(overMs / MINUTE));
  const claimed = await tx.insert(overbreakNotices).values({ eventId: startEventId, minutesOver: minutes }).onConflictDoNothing().returning({ id: overbreakNotices.eventId });
  if (claimed.length === 0) return false;

  const [me] = await tx.select({ userId: employees.userId, first: employees.legalFirstName, last: employees.legalLastName, preferred: employees.preferredName }).from(employees).where(eq(employees.id, employeeId));
  const chain = await timeChainUserIds(tx, employeeId);
  const targets = (chain.length > 0 ? chain.slice(0, 1) : await hrUserIds()).filter((id) => id !== me.userId);
  await notify(
    tx,
    targets.map((userId) => ({
      userId,
      kind: "attendance.overbreak",
      title: `${reportName(me)} went over their ${breakLabel(plannedMinutes)} break`,
      body: `${minutes} ${minutes === 1 ? "minute" : "minutes"} over.`,
      link: "/team-attendance",
    })),
  );
  return true;
}

// --- Presence, claims and evidence ---------------------------------------------------------------

/** Records "still here" for a clocked-in person (the database clock). One row per person, no history. */
export async function touchPresence(executor: Executor, employeeId: string): Promise<void> {
  await executor.execute(sql`insert into time.clock_presence (employee_id, last_seen_at) values (${employeeId}, clock_timestamp()) on conflict (employee_id) do update set last_seen_at = clock_timestamp()`);
}

/** A waiting request that adds a clock-out for this person (the "I stopped at ..." flow). */
export async function pendingClockOut(executor: Executor, employeeId: string): Promise<{ id: string; atMs: number } | null> {
  const [row] = (await executor.execute(sql`
    select c.id, (select max((p->>'at')::timestamptz) from jsonb_array_elements(c.proposed) p where p->>'type' = 'clock_out') as at
    from time.clock_corrections c
    where c.employee_id = ${employeeId} and c.status = 'pending' and c.proposed @> '[{"type":"clock_out"}]'::jsonb
    order by c.created_at desc limit 1`)) as unknown as { id: string; at: string | Date }[];
  return row ? { id: row.id, atMs: new Date(row.at).getTime() } : null;
}

export const EVIDENCE_KEEP_DAYS = 90;
const EXT = new Map([["image/jpeg", "jpg"], ["image/png", "png"]]);

/** time-evidence/<employeeId>/<uuid>.<ext>, owned by the person. */
export const evidencePath = (employeeId: string, mime: string) => `time-evidence/${employeeId}/${randomUUID()}.${EXT.get(mime) ?? "jpg"}`;

/** The real type of an image from its first bytes, or null when it is neither JPEG nor PNG. */
export function imageType(bytes: Uint8Array): "image/jpeg" | "image/png" | null {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  return null;
}

/**
 * Checks the screenshots a person wants to attach: they must be the person's own, not attached yet, really there, a real
 * JPEG or PNG and small enough. A bad file is deleted. Fills in the size and checksum and returns the verified ids.
 */
export async function verifyEvidence(tx: Executor, employeeId: string, ids: string[], maxBytes: number, uploadedBy?: string): Promise<string[]> {
  const unique = [...new Set(ids)];
  const verified: string[] = [];
  for (const id of unique) {
    const [row] = await tx.select().from(correctionEvidence).where(and(eq(correctionEvidence.id, id), eq(correctionEvidence.employeeId, employeeId), isNull(correctionEvidence.correctionId), isNull(correctionEvidence.extraRequestId), isNull(correctionEvidence.issueId), isNull(correctionEvidence.leaveRequestId), isNull(correctionEvidence.purgedAt))).limit(1);
    if (!row || (uploadedBy && row.uploadedBy && row.uploadedBy !== uploadedBy)) throw new ActionFailure("One of the screenshots is not valid. Add it again.");
    const bytes = await getDocumentStorage().read(BUCKETS.employee, row.storagePath);
    const type = bytes ? imageType(bytes) : null;
    if (!bytes || !type || type !== row.mime || bytes.length > maxBytes) {
      await getDocumentStorage().remove(BUCKETS.employee, [row.storagePath]).catch(() => undefined);
      await tx.delete(correctionEvidence).where(eq(correctionEvidence.id, row.id));
      throw new ActionFailure("A screenshot could not be used. Use a JPG or PNG under 5 MB and add it again.");
    }
    await tx.update(correctionEvidence).set({ sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }).where(eq(correctionEvidence.id, row.id));
    verified.push(row.id);
  }
  return verified;
}

/**
 * A one-time upload ticket for one screenshot of a person (a time off request's proof). The row waits unattached until the request is sent; an
 * upload never attached is cleaned up after a day. At most 6 unused ones at a time. Callers authorize and rate-limit first.
 */
export async function issueEvidenceTicket(employeeId: string, uploadedBy: string, mime: "image/jpeg" | "image/png"): Promise<{ id: string; path: string; token: string }> {
  const [{ n }] = (await db.execute(sql`select count(*)::int as n from time.correction_evidence where employee_id = ${employeeId} and uploaded_by = ${uploadedBy} and correction_id is null and extra_request_id is null and issue_id is null and leave_request_id is null and purged_at is null`)) as unknown as { n: number }[];
  if (n >= 6) throw new ActionFailure("You have unused screenshots waiting. Send your request first, or try again tomorrow.");
  const path = evidencePath(employeeId, mime);
  const { token } = await getDocumentStorage().createSignedUpload(BUCKETS.employee, path);
  const [row] = await db.insert(correctionEvidence).values({ employeeId, storagePath: path, mime, uploadedBy }).returning({ id: correctionEvidence.id });
  return { id: row.id, path, token };
}

export type EvidenceView = { id: string; employeeId: string; storagePath: string; mime: string; correctionId: string | null; extraRequestId: string | null; issueId: string | null; leaveRequestId: string | null };

/**
 * Who may see a screenshot, shared by the download link (`openEvidence`) and the in-page picture route: the person who sent it, their lead
 * (the time chain, or the time-off chain for a time-off request's proof) and HR. Throws ForbiddenError without access and ActionFailure when the
 * file is gone. The rate limit is the caller's.
 */
export async function authorizeEvidenceView(actor: AuthzUser, evidenceId: string): Promise<EvidenceView> {
  const [ev] = await db.select().from(correctionEvidence).where(eq(correctionEvidence.id, evidenceId)).limit(1);
  if (!ev || (!ev.correctionId && !ev.extraRequestId && !ev.issueId && !ev.leaveRequestId) || ev.purgedAt) throw new ActionFailure("That screenshot is no longer available.");
  const [person] = await db.select({ userId: employees.userId }).from(employees).where(eq(employees.id, ev.employeeId));
  if (ev.leaveRequestId) {
    // A time off request's proof: the person, their lead (the time-off chain) and HR.
    if (person?.userId === actor.id) await authorize(actor, "timeoff.request", { ownerUserId: actor.id });
    else if (!can(actor, "timeoff.approve", { ownerUserId: person?.userId ?? undefined, managerChainUserIds: await timeChainUserIds(db, ev.employeeId) })) await authorize(actor, "timeoff.approve_final");
  } else if (person?.userId === actor.id) await authorize(actor, "attendance.request_correction", { ownerUserId: actor.id });
  else await authorize(actor, "attendance.approve_correction", { ownerUserId: person?.userId ?? undefined, managerChainUserIds: await timeChainUserIds(db, ev.employeeId) });
  return { id: ev.id, employeeId: ev.employeeId, storagePath: ev.storagePath, mime: ev.mime, correctionId: ev.correctionId, extraRequestId: ev.extraRequestId, issueId: ev.issueId, leaveRequestId: ev.leaveRequestId };
}

/** Audits one full-size open of a screenshot (ids only, never the picture). */
export async function auditEvidenceView(actor: AuthzUser & { email?: string }, ev: EvidenceView): Promise<void> {
  await writeAudit({ actor: { id: actor.id, email: actor.email ?? "" }, action: "clock.evidence_view", targetType: "employee", targetId: ev.employeeId, metadata: { evidenceId: ev.id, correctionId: ev.correctionId, extraRequestId: ev.extraRequestId, issueId: ev.issueId, leaveRequestId: ev.leaveRequestId } });
}

/** Attaches screenshots that were just verified (verifyEvidence) to a time off request. Call inside the transaction that creates the request. */
export async function attachEvidenceToLeave(tx: Executor, evidenceIds: string[], leaveRequestId: string): Promise<void> {
  if (evidenceIds.length === 0) return;
  await tx.update(correctionEvidence).set({ leaveRequestId }).where(inArray(correctionEvidence.id, evidenceIds));
}

// ---- Changing recorded time (add events, remove wrong ones) ---------------------------------------------------------------------

const DAY_MS = 86_400_000;
/** An appeal from the person or a lead's proposal may go this far back; HR and Super Admin may change time further back (but not further than a year). */
export const MAX_APPEAL_AGE_MS = 31 * DAY_MS;
export const MAX_EDIT_AGE_MS = 365 * DAY_MS;

export type ProposedEvents = { type: ClockType; at: string; clientId?: string }[];

/**
 * Replays the person's events (without the ones being removed) together with the proposed ones: every proposed event must fit, nothing
 * that fitted before may stop fitting (for example removing a clock-in and leaving its clock-out), and no session may run over 16 hours.
 * `maxAgeMs` is how far back a change may reach (null = no limit besides a year). Returns the reason it cannot be applied, or null.
 */
export async function checkProposal(
  employeeId: string,
  proposed: ProposedEvents,
  nowMs: number,
  lock?: Pick<typeof db, "execute">,
  opts: { voidIds?: string[]; maxAgeMs?: number } = {},
): Promise<string | null> {
  const executor = lock ?? db;
  const voidIds = opts.voidIds ?? [];
  const maxAge = opts.maxAgeMs ?? MAX_APPEAL_AGE_MS;
  const times = proposed.map((p) => Date.parse(p.at));
  if (times.some((t) => t > nowMs + 60_000)) return "A correction cannot be in the future.";
  if (times.some((t) => t < nowMs - maxAge)) return maxAge >= MAX_EDIT_AGE_MS ? "Changes can only go back a year." : "Corrections can only go back 31 days. Ask HR for older ones.";

  // The time of an event being removed also counts: it is part of the stretch of the record that changes.
  let voidTimes: number[] = [];
  if (voidIds.length > 0) {
    const found = (await executor.execute(sql`select (extract(epoch from occurred_at) * 1000)::float8 as at from time.clock_events where employee_id = ${employeeId} and id = any(${`{${voidIds.join(",")}}`}::uuid[])`)) as unknown as { at: number }[];
    voidTimes = found.map((r) => Number(r.at));
  }
  const all = [...times, ...voidTimes];
  if (all.length === 0) return null;
  if (voidTimes.some((t) => t < nowMs - maxAge)) return maxAge >= MAX_EDIT_AGE_MS ? "Changes can only go back a year." : "Corrections can only go back 31 days. Ask HR for older ones.";

  const from = Math.min(...all) - DAY_MS;
  const to = Math.max(...all) + DAY_MS;
  const existing = ((await executor.execute(sql`
    select id, type, (extract(epoch from occurred_at) * 1000)::float8 as at, (extract(epoch from created_at) * 1000)::float8 as created_ms
    from time.v_clock_events where employee_id = ${employeeId} and occurred_at between to_timestamp(${from / 1000}) and to_timestamp(${to / 1000})`)) as unknown as {
    id: string; type: ClockType; at: number; created_ms: number;
  }[]).map((r) => ({ id: r.id, type: r.type, at: Number(r.at), createdAtMs: Number(r.created_ms) }));
  // Anything already inconsistent before the change is not this change's problem. But the proposed events must fit,
  // and they must not make an event that was fine before stop fitting (for example a clock-in before an open session).
  const baselineInvalid = new Set(replayClock(existing).invalid.map((e) => e.id));
  const kept = existing.filter((e) => !voidIds.includes(e.id ?? ""));
  const withProposed = [...kept, ...proposed.map((p, i) => ({ id: `proposed-${i}`, type: p.type, at: Date.parse(p.at), createdAtMs: Number.MAX_SAFE_INTEGER }))];
  const replay = replayClock(withProposed);
  if (replay.invalid.some((e) => e.id?.startsWith("proposed-") || !baselineInvalid.has(e.id))) return voidIds.length > 0 ? "That change does not fit with the other clock events (for example a clock-out left with no clock-in)." : "Those events do not fit with your existing clock events (for example a clock-out with no clock-in).";
  if (replay.sessions.some((s) => (s.endAt ?? nowMs) - s.startAt > MAX_SESSION_MS)) return "That would make a session longer than 16 hours.";
  return null;
}

/**
 * "I forgot to clock out" asks for ONE clock-out at the time the person really stopped. When they only clocked out later (for example
 * after a lead noticed the clock still running), that earlier time falls inside a session that already ends with a later clock-out, and
 * adding it would leave two clock-outs in a row. The later clock-out was recorded in the wrong place, so it is the one to replace:
 * returns its id (to be removed together with the correction, once approved), or [] when this is not that case.
 */
export async function lateClockOutsReplacedBy(employeeId: string, proposed: ProposedEvents): Promise<string[]> {
  if (proposed.length !== 1 || proposed[0].type !== "clock_out") return [];
  const at = Date.parse(proposed[0].at);
  if (Number.isNaN(at)) return [];
  const existing = await loadEventsBetween(db, employeeId, at - DAY_MS, at + DAY_MS);
  const session = replayClock(existing).sessions.find((s) => s.startAt < at && s.endAt !== null && s.endAt > at);
  return session?.endEventId ? [session.endEventId] : [];
}

/** Marks proof screenshots deleted when another module removed their files (the Support desk, for the ones carried into tickets). */
export async function markEvidencePurged(paths: readonly string[], now: Date): Promise<void> {
  if (paths.length === 0) return;
  await db.update(correctionEvidence).set({ purgedAt: now }).where(and(inArray(correctionEvidence.storagePath, [...paths]), isNull(correctionEvidence.purgedAt)));
}
