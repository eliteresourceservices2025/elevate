import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { formatInZone } from "@/lib/time";
import { BUCKETS, getDocumentStorage } from "@/modules/documents/storage";
import { hrUserIds, notify } from "@/modules/notifications/service";
import { timeChainUserIds, reportName } from "@/modules/org/service";
import { MAX_OPEN_SESSION_MS, QUIET_AFTER_MS, buildDays, hasLongSession } from "./clock";
import { activityFlagsFor } from "@/modules/activity/flags";
import { clockSourceOf } from "./clock-source";
import { isJibbleRetired } from "@/modules/jibble/retirement";
import { attendanceDayClients, attendanceDays, clockSelfies, correctionEvidence, missedClockoutNotices, quietNotices } from "./schema";
import { MINUTE } from "./clock";
import { BREAK_GRACE_MINUTES, rulesByDay, unchosenHalfMarks } from "./billing";
import { timeRulesFrom } from "./time-rules";
import { EXTRA_THRESHOLD_MINUTES, addDays, earlyLeaveMinutes, extraMinutes, halfDayOn, hasScheduleAround, lateMinutes, shiftOn } from "./schedule";
import { loadEffectiveSchedules, loadEffectiveSchedulesFor } from "./schedule-service";
import { approvedExtra, effectiveEndMs, grantedByDate, minutesInWindows } from "./extra-hours";
import { approvedWindows, assignedClients } from "./extra-hours-service";
import { historicalHolidayDatesFor } from "@/modules/timeoff/service";
import { approvalKey, attendanceRows, dayState, latestApprovals } from "./hours-service";
import { mondayOf } from "./pay-periods";
import { approvedMakeupWindows } from "./makeup-service";
import { EVIDENCE_KEEP_DAYS, SELFIE_KEEP_DAYS, loadEventsBetween, notifyOverbreak, onFullDayLeave, prefsFor, rulesFor } from "./service";

// Background work (no signed-in person). src/inngest wraps these in scheduled functions.

const DAY_MS = 86_400_000;

export type RebuildRun = { people: number; days: number };

/**
 * A scheduled day that has ended with no clocking, no approved leave and no holiday is "absent". The day gets a row with no
 * sessions so the lead sees it; when something changes later (a correction, approved leave) the flag is taken off again.
 */
async function flagAbsences(now: Date, from: string, to: string, onlyEmployeeId?: string, normalDaysBack?: number): Promise<number> {
  // Include existing absence rows, even if the schedule that produced them was removed or shortened.
  const ids = (await db.execute(sql`
    select distinct candidates.employee_id from (
      select s.employee_id from time.schedules s where s.removed_at is null and s.effective_from <= (${to}::date + 1)
        and (s.effective_to is null or s.effective_to >= (${from}::date - 1))
      union
      select d.employee_id from time.attendance_days d where d.date between ${from}::date and ${to}::date
        and 'absent' = any(d.flags)
    ) candidates join core.employees e on e.id = candidates.employee_id
    where e.archived_at is null and e.status <> 'separated'
      ${onlyEmployeeId ? sql`and candidates.employee_id = ${onlyEmployeeId}` : sql``}`)) as unknown as { employee_id: string }[];
  const byPerson = await loadEffectiveSchedulesFor(db, ids.map((r) => r.employee_id));
  let written = 0;

  for (const { employee_id: employeeId } of ids) {
    const schedules = byPerson.get(employeeId) ?? [];
    const prefs = await prefsFor(db, employeeId);
    const holidays = await historicalHolidayDatesFor(db, employeeId, from, to);
    const today = formatInZone(now, prefs.zone, "yyyy-MM-dd");
    const first = normalDaysBack === undefined ? from : formatInZone(now.getTime() - normalDaysBack * DAY_MS, prefs.zone, "yyyy-MM-dd");
    const last = to < today ? to : addDays(today, -1);
    for (let date = first; date <= last; date = addDays(date, 1)) {
      const shift = shiftOn(schedules, prefs.zone, date);
      const [worked] = (await db.execute(sql`select 1 as ok from time.attendance_days where employee_id = ${employeeId} and date = ${date}::date and sessions > 0`)) as unknown as { ok: number }[];
      const leave = shift && !worked ? (await db.execute(sql`select 1 as ok from time.leave_requests where employee_id = ${employeeId} and status = 'approved' and start_date <= ${date}::date and end_date >= ${date}::date limit 1`)) as unknown as { ok: number }[] : [];
      const absent = shift && !worked && leave.length === 0 && !holidays.has(date) && shift.endMs <= now.getTime();
      if (absent) {
        await db.execute(sql`
          insert into time.attendance_days (employee_id, date, sessions, scheduled_minutes, flags) values (${employeeId}, ${date}::date, 0, ${shift.scheduledMinutes}, array['absent'])
          on conflict (employee_id, date) do update set scheduled_minutes = excluded.scheduled_minutes,
            flags = case when 'absent' = any(time.attendance_days.flags) then time.attendance_days.flags else array_append(time.attendance_days.flags, 'absent') end`);
        written += 1;
      } else {
        // A row created solely to record absence has no event-derived data to retain.
        await db.execute(sql`delete from time.attendance_days where employee_id = ${employeeId} and date = ${date}::date
          and sessions = 0 and 'absent' = any(flags) and flags <@ array['absent']::text[]
          and not exists (select 1 from time.v_clock_events ev where ev.employee_id = ${employeeId}
            and (ev.occurred_at at time zone ${prefs.zone})::date = ${date}::date)`);
        await db.execute(sql`update time.attendance_days set flags = array_remove(flags, 'absent'),
          scheduled_minutes = case when ${shift?.scheduledMinutes ?? null}::int is null then null else scheduled_minutes end
          where employee_id = ${employeeId} and date = ${date}::date and 'absent' = any(flags)`);
      }
    }
  }
  return written;
}

/**
 * Rebuilds attendance_days for the last few days from the clock events. Safe to run any time and as often as needed:
 * it replaces the rows from the events and nothing else, so the table is never edited by hand.
 * Flags: open_session, outside_range, corrected, idle_unanswered, overbreak, on_leave, and against the person's schedule: late,
 * left_early, extra_hours, rest_day_work, holiday_work and absent. People with no schedule get none of those.
 */
export async function rebuildAttendanceDays(now = new Date(), daysBack = 3, onlyEmployeeId?: string): Promise<RebuildRun> {
  const fromMs = now.getTime() - (daysBack + 2) * DAY_MS;
  const earliest = new Date(now.getTime() - (daysBack + 1) * DAY_MS).toISOString().slice(0, 10);
  const latest = new Date(now.getTime() + DAY_MS).toISOString().slice(0, 10);
  // The normal nightly job searches event owners; the explicit maintenance path supplies one owner.
  const people = onlyEmployeeId
    ? [{ employee_id: onlyEmployeeId }]
    : ((await db.execute(sql`select distinct employee_id from time.v_clock_events where occurred_at >= to_timestamp(${fromMs / 1000})`)) as unknown as { employee_id: string }[]);
  return rebuildRange(people, earliest, latest, fromMs - DAY_MS, now.getTime(), now, daysBack, onlyEmployeeId);
}

/**
 * Explicit maintenance after an approved October 2026 import: rebuild one person's inclusive date range (up to 31 days).
 * Run separately after the import commits; this uses the ordinary global database, never a caller's import transaction.
 */
export async function rebuildHistoricalAttendanceDays(employeeId: string, from: string, to: string, now = new Date()): Promise<RebuildRun> {
  const valid = /^2026-10-(0[1-9]|[12]\d|3[01])$/;
  const fromMs = Date.parse(`${from}T00:00:00Z`);
  const toMs = Date.parse(`${to}T00:00:00Z`);
  if (!(/^[\da-f-]{36}$/i.test(employeeId) && employeeId.split("-").map((part) => part.length).join() === "8,4,4,4,12") || !valid.test(from) || !valid.test(to) || fromMs > toMs || (toMs - fromMs) / DAY_MS >= 31)
    throw new Error("Choose one person and up to 31 ordered days in October 2026.");
  const prefs = await prefsFor(db, employeeId);
  if (to >= formatInZone(now, prefs.zone, "yyyy-MM-dd")) throw new Error("Historical attendance must end before today.");
  // An open session at the lower edge cannot be replayed from a bounded read. Do not guess its hours.
  const eventFromMs = fromMs - 2 * DAY_MS;
  const [boundary] = (await db.execute(sql`
    select type from time.v_clock_events where employee_id = ${employeeId}
      and occurred_at < to_timestamp(${eventFromMs / 1000})
    order by occurred_at desc, created_at desc limit 1`)) as unknown as { type: string }[];
  if (boundary && boundary.type !== "clock_out") throw new Error("A clock session crosses the reconciliation boundary. Review it before rebuilding.");
  // Two days of zone margin before and after, so overnight sessions remain inside the bounded event read.
  return rebuildRange([{ employee_id: employeeId }], from, to, eventFromMs, toMs + 3 * DAY_MS, now);
}

async function rebuildRange(people: { employee_id: string }[], from: string, to: string, eventFromMs: number, eventToMs: number, now: Date, normalDaysBack?: number, onlyEmployeeId?: string): Promise<RebuildRun> {
  let written = 0;
  const rulesFrom = await timeRulesFrom(db);

  for (const { employee_id: employeeId } of people) {
    const prefs = await prefsFor(db, employeeId);
    const rules = await rulesFor(db, employeeId);
    // Someone whose hours come from Jibble: the screenshot checks do not apply (there is no ELEVATE clock call to compare), and time with
    // no client is flagged when they work for more than one client, so a lead maps it before approving.
    const fromJibble = (await clockSourceOf(db, employeeId)) === "jibble";
    // Jibble is turned off for them: an old Jibble comparison is no longer a reason to flag their days.
    const jibbleOff = await isJibbleRetired(db, employeeId);
    const multiClient = fromJibble && (await assignedClients(db, employeeId)).length > 1;
    const earliest = normalDaysBack === undefined ? from : formatInZone(now.getTime() - normalDaysBack * DAY_MS, prefs.zone, "yyyy-MM-dd");
    const today = normalDaysBack === undefined ? to : formatInZone(now, prefs.zone, "yyyy-MM-dd");
    // A two-day margin pairs overnight sessions at either edge without reading unrelated attendance history.
    // A day is stamped with the moment its events were read, so a slower run that read older events never overwrites a newer one.
    const readAt = new Date();
    const events = await loadEventsBetween(db, employeeId, eventFromMs, eventToMs);
    const schedules = await loadEffectiveSchedules(db, employeeId);
    const holidays = await historicalHolidayDatesFor(db, employeeId, earliest, today);
    const approved = await approvedWindows(db, employeeId, eventFromMs, eventToMs + DAY_MS);
    const granted = grantedByDate(approved, prefs.zone);
    const makeupWindows = await approvedMakeupWindows(db, employeeId, eventFromMs, eventToMs + DAY_MS);
    // From the day the grace rules start, a day's totals are what the timesheet reads (billable); the recorded ones are kept beside them.
    const ruleBook = rulesByDay({ rulesFrom, schedules, zone: prefs.zone, windows: [...approved, ...makeupWindows], holidays, billable: !fromJibble });
    const days = buildDays(events, prefs.zone, undefined, ruleBook).filter((d) => d.date >= earliest && d.date <= today);

    for (const d of days) {
      const end = d.lastOut ?? (normalDaysBack === undefined ? eventToMs : now.getTime());
      const flagRows = (await db.execute(sql`
        select
          bool_or(outside_allowed_range) as outside,
          bool_or(source = 'admin_correction') as corrected
        from time.v_clock_events
        where employee_id = ${employeeId} and occurred_at between to_timestamp(${d.firstIn / 1000}) and to_timestamp(${end / 1000})`)) as unknown as { outside: boolean | null; corrected: boolean | null }[];
      const [idle] = (await db.execute(sql`
        select count(*)::int as n from time.idle_prompts
        where employee_id = ${employeeId} and answered_at is null and prompted_at <= to_timestamp(${(now.getTime() - 10 * 60_000) / 1000})
          and prompted_at between to_timestamp(${d.firstIn / 1000}) and to_timestamp(${end / 1000})`)) as unknown as { n: number }[];

      // A team that expects end-of-day reports: a finished session with no note is flagged (cleared on the next rebuild once written).
      const endedIds = d.sessionList.filter((s) => s.endAt !== null && s.eventId).map((s) => s.eventId as string);
      let missingEod = false;
      if (rules.eodExpected && endedIds.length > 0) {
        const [have] = (await db.execute(sql`select count(*)::int as n from time.shift_notes where session_event_id in (${sql.join(endedIds.map((id) => sql`${id}`), sql`, `)})`)) as unknown as { n: number }[];
        missingEod = have.n < endedIds.length;
      }

      // A team that uses Jibble: a clock-in whose Jibble call was skipped (no match) or failed means no screenshots ran that day.
      const [noShots] = rules.jibbleMirror
        ? ((await db.execute(sql`select 1 as ok from time.jibble_link_log where employee_id = ${employeeId} and source = 'event' and status in ('skipped', 'failed') and last_error is distinct from 'not sent: not the production environment'
            and created_at between to_timestamp(${d.firstIn / 1000}) and to_timestamp(${(end + 3_600_000) / 1000}) limit 1`)) as unknown as { ok: number }[])
        : [];
      // The clock stopped by itself that day (the hours ran out): a clock-out written by auto-stop.
      const [autoStopped] = (await db.execute(sql`select 1 as ok from time.v_clock_events where employee_id = ${employeeId} and source = 'auto_stop' and occurred_at between to_timestamp(${d.firstIn / 1000}) and to_timestamp(${(end + 3_600_000) / 1000}) limit 1`)) as unknown as { ok: number }[];
      const [jibbleFlag] = (await db.execute(sql`select 1 as ok from time.jibble_daily where employee_id = ${employeeId} and date = ${d.date}::date and flagged`)) as unknown as { ok: number }[];

      // Against the person's schedule: late, left early, extra hours (a rest day or holiday counts in full).
      const shift = shiftOn(schedules, prefs.zone, d.date);
      const hasSchedule = hasScheduleAround(schedules, d.date);
      const holiday = holidays.has(d.date);
      // Make-up hours: time worked inside an approved make-up window is straight time, not extra. Only time beyond the scheduled hours can be make-up
      // (it never eats into the regular shift).
      const beyondSchedule = hasSchedule ? Math.max(0, d.workedMinutes - (shift?.scheduledMinutes ?? 0)) : d.workedMinutes;
      const makeupMinutes = makeupWindows.length > 0 ? Math.min(minutesInWindows(d.sessionList, makeupWindows), beyondSchedule) : 0;
      const workedForExtra = d.workedMinutes - makeupMinutes;
      // Days before the grace rules: a half day with no half chosen is judged on hours alone (the rule book does this for later days).
      const unchosen = !d.billing && shift && !holiday && halfDayOn(schedules, d.date) === "unknown" ? unchosenHalfMarks(shift.scheduledMinutes, d.workedMinutes) : null;
      const late = d.billing ? d.billing.lateMinutes : unchosen ? unchosen.lateMinutes : shift && !holiday ? lateMinutes(d.firstIn, shift, rules.lateGraceMinutes) : 0;
      const early = d.billing ? (d.open ? 0 : d.billing.earlyLeaveMinutes) : unchosen ? (d.open ? 0 : unchosen.earlyLeaveMinutes) : shift && !holiday && d.lastOut !== null && !d.open ? earlyLeaveMinutes(d.lastOut, shift, rules.lateGraceMinutes) : 0;
      // A person with no schedule has no regular hours to measure against, so only time worked INSIDE an approved extra-hours window
      // is extra (and it is approved by definition). Everything else is plain worked time, with nothing flagged.
      const inWindows = hasSchedule ? 0 : minutesInWindows(d.sessionList, approved);
      const extra = hasSchedule ? extraMinutes({ workedMinutes: workedForExtra, breakMinutes: d.breakMinutes, shift, hasSchedule, holiday }) : inWindows >= EXTRA_THRESHOLD_MINUTES ? inWindows : 0;
      // What approved extra hours requests cover, and what is left over (unapproved).
      const split = hasSchedule ? approvedExtra(extra, granted.get(d.date) ?? 0) : { approved: extra, unapproved: 0 };

      const flags = [
        d.open ? "open_session" : null,
        hasLongSession(d.sessionList) ? "long_session" : null,
        late > 0 ? "late" : null,
        early > 0 ? "left_early" : null,
        extra > 0 ? "extra_hours" : null,
        split.unapproved > 0 ? "unapproved_extra" : null,
        hasSchedule && !shift && !holiday && workedForExtra >= EXTRA_THRESHOLD_MINUTES ? "rest_day_work" : null,
        holiday && workedForExtra >= EXTRA_THRESHOLD_MINUTES ? "holiday_work" : null,
        makeupMinutes > 0 ? "makeup_hours" : null,
        flagRows[0]?.outside ? "outside_range" : null,
        flagRows[0]?.corrected ? "corrected" : null,
        idle.n > 0 ? "idle_unanswered" : null,
        d.overbreakMinutes > 0 ? "overbreak" : null,
        autoStopped ? "auto_stopped" : null,
        missingEod ? "no_eod" : null,
        jibbleFlag && !fromJibble && !jibbleOff ? "jibble_mismatch" : null,
        noShots && !fromJibble ? "no_screenshots" : null,
        multiClient && d.sessionList.some((x) => x.clients.some((c) => c.clientId === null)) ? "needs_client" : null,
        (await onFullDayLeave(db, employeeId, d.date)) ? "on_leave" : null,
        ...(await activityFlagsFor(employeeId, d.firstIn, end)),
      ].filter((f): f is string => f !== null);

      const values = {
        sessions: d.sessions,
        workedMinutes: d.workedMinutes,
        breakMinutes: d.breakMinutes,
        overbreakMinutes: d.overbreakMinutes,
        scheduledMinutes: shift?.scheduledMinutes ?? null,
        lateMinutes: late,
        earlyLeaveMinutes: early,
        extraMinutes: extra,
        approvedExtraMinutes: split.approved,
        makeupMinutes,
        firstIn: d.billing ? (d.billing.billableIn === null ? null : new Date(d.billing.billableIn)) : new Date(d.firstIn),
        lastOut: d.billing ? (d.billing.billableOut === null || d.open ? null : new Date(d.billing.billableOut)) : d.lastOut ? new Date(d.lastOut) : null,
        actualFirstIn: d.billing ? new Date(d.firstIn) : null,
        actualLastOut: d.billing && d.lastOut ? new Date(d.lastOut) : null,
        actualWorkedMinutes: d.billing?.actualWorkedMinutes ?? null,
        actualBreakMinutes: d.billing?.actualBreakMinutes ?? null,
        // Set only where the grace rules change what is recorded (ELEVATE clock, a fixed shift): payroll reads it to know which days those are.
        graceMinutes: d.billing && shift && !holiday && !fromJibble ? d.billing.graceMinutes : null,
        flags,
        builtAt: readAt,
      };
      await db.transaction(async (tx) => {
        const saved = await tx
          .insert(attendanceDays)
          .values({ employeeId, date: d.date, ...values })
          .onConflictDoUpdate({ target: [attendanceDays.employeeId, attendanceDays.date], set: values, setWhere: sql`${attendanceDays.builtAt} <= ${readAt.toISOString()}::timestamptz` })
          .returning({ date: attendanceDays.date });
        if (saved.length === 0) return; // a newer run already wrote this day
        // The day's time by client (rebuilt with the day; only days with time that belongs to a client have rows).
        await tx.delete(attendanceDayClients).where(and(eq(attendanceDayClients.employeeId, employeeId), eq(attendanceDayClients.date, d.date)));
        // Each make-up request that started this day is credited with the minutes worked inside its window (never more than was missed).
        for (const w of makeupWindows) {
          if (formatInZone(w.startMs, prefs.zone, "yyyy-MM-dd") !== d.date) continue;
          await tx.execute(sql`update time.makeup_requests set made_up_minutes = ${Math.min(w.missedMinutes, minutesInWindows(d.sessionList, [w]))} where id = ${w.id}`);
        }
        if (d.clients.length > 0) {
          await tx.insert(attendanceDayClients).values(d.clients.map((c) => ({ employeeId, date: d.date, clientId: c.clientId, workedMinutes: c.workedMinutes, breakMinutes: c.breakMinutes })));
        }
      });
      written += 1;
    }
  }
  if (normalDaysBack === undefined) {
    written += await flagAbsences(now, from, to, people[0].employee_id);
  } else {
    written += await flagAbsences(now, from, to, onlyEmployeeId, normalDaysBack);
  }
  return { people: people.length, days: written };
}

/**
 * Hourly: someone still clocked in once their shift has ended plus the team's grace period probably forgot to clock out; so does
 * a session open for more than 12 hours (the backstop for people with no schedule). The person and their lead are told once per session.
 */
export async function runMissedClockouts(now = new Date()): Promise<{ noticed: number }> {
  const atShiftEnd = await missedAtShiftEnd(now);
  const backstop = await missedAfterTwelveHours(now);
  return { noticed: atShiftEnd + backstop.noticed };
}

/** Open sessions of people with a schedule whose shift ended more than the team's grace ago. */
async function missedAtShiftEnd(now: Date): Promise<number> {
  const open = (await db.execute(sql`
    select s.employee_id, s.event_id, s.last_in_ms, e.user_id, e.legal_first_name as first, e.legal_last_name as last, e.preferred_name as preferred
    from (
      select employee_id,
             (array_agg(id order by occurred_at desc, created_at desc) filter (where type = 'clock_in'))[1] as event_id,
             (array_agg(type order by occurred_at desc, created_at desc))[1] as last_type,
             (extract(epoch from max(occurred_at) filter (where type = 'clock_in')) * 1000)::float8 as last_in_ms
      from time.v_clock_events where occurred_at > now() - interval '3 days' group by employee_id
    ) s
    join core.employees e on e.id = s.employee_id
    where s.last_type <> 'clock_out' and s.event_id is not null
      and not exists (select 1 from time.missed_clockout_notices n where n.event_id = s.event_id)`)) as unknown as {
    employee_id: string; event_id: string; last_in_ms: number; user_id: string | null; first: string; last: string; preferred: string | null;
  }[];
  if (open.length === 0) return 0;

  const schedules = await loadEffectiveSchedulesFor(db, open.map((o) => o.employee_id));
  const hr = await hrUserIds();
  let noticed = 0;
  for (const o of open) {
    const list = schedules.get(o.employee_id);
    if (!list) continue;
    const prefs = await prefsFor(db, o.employee_id);
    const shift = shiftOn(list, prefs.zone, formatInZone(Number(o.last_in_ms), prefs.zone, "yyyy-MM-dd"));
    if (!shift) continue;
    const rules = await rulesFor(db, o.employee_id);
    // Approved extra hours that run on from the shift push the end back: nobody is "past their shift" while allowed to work.
    const windows = await approvedWindows(db, o.employee_id, shift.endMs - DAY_MS, now.getTime() + DAY_MS);
    if (now.getTime() <= effectiveEndMs(shift.endMs, windows) + rules.graceMinutes * MINUTE) continue;

    await db.transaction(async (tx) => {
      const claimed = await tx.insert(missedClockoutNotices).values({ eventId: o.event_id }).onConflictDoNothing().returning({ id: missedClockoutNotices.eventId });
      if (claimed.length === 0) return;
      noticed += 1;
      const name = reportName({ first: o.first, last: o.last, preferred: o.preferred });
      const ended = formatInZone(shift.endMs, prefs.zone, "h:mm a");
      if (o.user_id) await notify(tx, { userId: o.user_id, kind: "attendance.missed_clockout", title: "Your shift has ended and you are still clocked in", body: `Your shift ended at ${ended}. Clock out, or ask for extra hours if you are working past it.`, link: "/attendance" });
      const chain = await timeChainUserIds(tx, o.employee_id);
      const targets = (chain.length > 0 ? chain.slice(0, 1) : hr).filter((id) => id !== o.user_id);
      await notify(tx, targets.map((userId) => ({ userId, kind: "attendance.missed_clockout_lead", title: `${name} is still clocked in after their shift`, body: `Their shift ended at ${ended}. They may have forgotten to clock out.`, link: "/team-attendance" })));
    });
  }
  return noticed;
}

async function missedAfterTwelveHours(now: Date): Promise<{ noticed: number }> {
  const cutoff = new Date(now.getTime() - MAX_OPEN_SESSION_MS);
  const open = (await db.execute(sql`
    select s.employee_id, s.event_id, e.user_id, e.legal_first_name as first, e.legal_last_name as last, e.preferred_name as preferred
    from (
      select employee_id,
             (array_agg(id order by occurred_at desc, created_at desc) filter (where type = 'clock_in'))[1] as event_id,
             (array_agg(type order by occurred_at desc, created_at desc))[1] as last_type,
             (max(occurred_at) filter (where type = 'clock_in')) as last_in
      from time.v_clock_events where occurred_at > now() - interval '7 days' group by employee_id
    ) s
    join core.employees e on e.id = s.employee_id
    where s.last_type <> 'clock_out' and s.last_in < ${cutoff.toISOString()}::timestamptz
      and not exists (select 1 from time.missed_clockout_notices n where n.event_id = s.event_id)`)) as unknown as {
    employee_id: string; event_id: string; user_id: string | null; first: string; last: string; preferred: string | null;
  }[];

  let noticed = 0;
  const hr = await hrUserIds();
  for (const o of open) {
    await db.transaction(async (tx) => {
      const claimed = await tx.insert(missedClockoutNotices).values({ eventId: o.event_id }).onConflictDoNothing().returning({ id: missedClockoutNotices.eventId });
      if (claimed.length === 0) return;
      noticed += 1;
      const name = reportName({ first: o.first, last: o.last, preferred: o.preferred });
      if (o.user_id) await notify(tx, { userId: o.user_id, kind: "attendance.missed_clockout", title: "You may have forgotten to clock out", body: "Your session has been open for over 12 hours. Clock out, or ask for a time correction.", link: "/attendance" });
      const chain = await timeChainUserIds(tx, o.employee_id);
      const targets = (chain.length > 0 ? chain.slice(0, 1) : hr).filter((id) => id !== o.user_id);
      await notify(tx, targets.map((userId) => ({ userId, kind: "attendance.missed_clockout_lead", title: `${name} has been clocked in for over 12 hours`, body: "They may have forgotten to clock out.", link: "/team-attendance" })));
    });
  }
  return { noticed };
}

/**
 * Every 15 minutes: someone who is clocked in and working but has not been seen for 2 hours (the page closed, the device
 * restarted or the connection dropped) is reported to their lead (HR when nobody is above) once per session. Nobody is clocked out.
 */
export async function runQuietSessionAlerts(now = new Date()): Promise<{ noticed: number }> {
  const cutoff = new Date(now.getTime() - QUIET_AFTER_MS);
  const quiet = (await db.execute(sql`
    select s.employee_id, s.event_id, e.user_id, e.legal_first_name as first, e.legal_last_name as last, e.preferred_name as preferred
    from (
      select employee_id,
             (array_agg(id order by occurred_at desc, created_at desc) filter (where type = 'clock_in'))[1] as event_id,
             (array_agg(type order by occurred_at desc, created_at desc))[1] as last_type,
             max(occurred_at) as last_event
      from time.v_clock_events where occurred_at > now() - interval '3 days' group by employee_id
    ) s
    join core.employees e on e.id = s.employee_id
    left join time.clock_presence p on p.employee_id = s.employee_id
    where s.last_type in ('clock_in', 'break_end', 'switch_client') and s.event_id is not null
      and greatest(s.last_event, coalesce(p.last_seen_at, s.last_event)) < ${cutoff.toISOString()}::timestamptz
      -- Someone whose hours come from Jibble never opens ELEVATE's clock page, so there is no presence to miss.
      and coalesce((select cs.source from time.clock_source cs where cs.employee_id = s.employee_id order by cs.set_at desc, cs.id desc limit 1), 'elevate') <> 'jibble'
      and not exists (select 1 from time.quiet_notices n where n.event_id = s.event_id)`)) as unknown as {
    employee_id: string; event_id: string; user_id: string | null; first: string; last: string; preferred: string | null;
  }[];

  let noticed = 0;
  const hr = await hrUserIds();
  for (const o of quiet) {
    await db.transaction(async (tx) => {
      const claimed = await tx.insert(quietNotices).values({ eventId: o.event_id }).onConflictDoNothing().returning({ id: quietNotices.eventId });
      if (claimed.length === 0) return;
      noticed += 1;
      const name = reportName({ first: o.first, last: o.last, preferred: o.preferred });
      const chain = await timeChainUserIds(tx, o.employee_id);
      const targets = (chain.length > 0 ? chain.slice(0, 1) : hr).filter((id) => id !== o.user_id);
      await notify(tx, targets.map((userId) => ({ userId, kind: "attendance.quiet_lead", title: `${name} has not been seen for 2 hours`, body: "They are still clocked in. Their page may be closed, their device off or their connection down.", link: "/team-attendance" })));
    });
  }
  return { noticed };
}

/** Daily: delete screenshots that were never attached (after a day) and attached ones 90 days after the decision. The rows stay. */
export async function purgeEvidence(now = new Date()): Promise<{ purged: number }> {
  const orphanCutoff = new Date(now.getTime() - DAY_MS);
  const keepCutoff = new Date(now.getTime() - EVIDENCE_KEEP_DAYS * DAY_MS);
  const orphans = await db.select({ id: correctionEvidence.id, path: correctionEvidence.storagePath }).from(correctionEvidence).where(sql`${correctionEvidence.correctionId} is null and ${correctionEvidence.extraRequestId} is null and ${correctionEvidence.issueId} is null and ${correctionEvidence.leaveRequestId} is null and ${correctionEvidence.purgedAt} is null and ${correctionEvidence.createdAt} < ${orphanCutoff.toISOString()}::timestamptz`).limit(500);
  if (orphans.length > 0) {
    await getDocumentStorage().remove(BUCKETS.employee, orphans.map((o) => o.path));
    for (const o of orphans) await db.delete(correctionEvidence).where(eq(correctionEvidence.id, o.id));
  }
  const old = (await db.execute(sql`
    select ev.id, ev.storage_path as path from time.correction_evidence ev join time.clock_corrections c on c.id = ev.correction_id
    where ev.purged_at is null and c.status <> 'pending' and c.decided_at < ${keepCutoff.toISOString()}::timestamptz
    union
    select ev.id, ev.storage_path as path from time.correction_evidence ev join time.tech_issue_reports r on r.id = ev.issue_id
    where ev.purged_at is null and r.status = 'handled' and r.handled_at < ${keepCutoff.toISOString()}::timestamptz
    union
    select ev.id, ev.storage_path as path from time.correction_evidence ev join time.leave_requests lr on lr.id = ev.leave_request_id
    where ev.purged_at is null and lr.status in ('approved', 'declined', 'cancelled') and lr.updated_at < ${keepCutoff.toISOString()}::timestamptz
      and lr.end_date < (${keepCutoff.toISOString()}::timestamptz)::date limit 500`)) as unknown as { id: string; path: string }[];
  if (old.length > 0) {
    await getDocumentStorage().remove(BUCKETS.employee, old.map((o) => o.path));
    for (const o of old) await db.update(correctionEvidence).set({ purgedAt: now }).where(eq(correctionEvidence.id, o.id));
  }
  return { purged: orphans.length + old.length };
}

/** Daily: delete clock-in selfies older than 30 days (the file goes; the row stays, marked purged). */
export async function purgeSelfies(now = new Date()): Promise<{ purged: number }> {
  const cutoff = new Date(now.getTime() - SELFIE_KEEP_DAYS * DAY_MS);
  const stale = await db.select({ id: clockSelfies.id, path: clockSelfies.storagePath }).from(clockSelfies).where(sql`${clockSelfies.purgedAt} is null and ${clockSelfies.takenAt} < ${cutoff.toISOString()}::timestamptz`).limit(500);
  if (stale.length === 0) return { purged: 0 };
  await getDocumentStorage().remove(BUCKETS.employee, stale.map((s) => s.path));
  for (const s of stale) await db.update(clockSelfies).set({ purgedAt: now }).where(eq(clockSelfies.id, s.id));
  return { purged: stale.length };
}

/**
 * Every few minutes: a timed break that is STILL running past its length (plus the 5 minute grace) is reported to the
 * lead now, instead of waiting for the person to come back. Each break is reported once (see notifyOverbreak).
 */
export async function runOverbreakAlerts(now = new Date()): Promise<{ noticed: number }> {
  const running = (await db.execute(sql`
    select last.employee_id, last.event_id, last.planned, last.piece, (extract(epoch from last.occurred_at) * 1000)::float8 as started_ms
    from (
      select distinct on (employee_id) employee_id, id as event_id, type, planned_break_minutes as planned, break_piece_minutes as piece, occurred_at
      from time.v_clock_events where occurred_at > now() - interval '12 hours'
      order by employee_id, occurred_at desc, created_at desc
    ) last
    where last.type = 'break_start' and last.planned is not null
      and last.occurred_at < to_timestamp(${(now.getTime() - (BREAK_GRACE_MINUTES + 1) * MINUTE) / 1000}) - (last.planned || ' minutes')::interval
      and not exists (select 1 from time.overbreak_notices n where n.event_id = last.event_id)`)) as unknown as {
    employee_id: string; event_id: string; planned: number; piece: number | null; started_ms: number;
  }[];

  let noticed = 0;
  for (const r of running) {
    const over = now.getTime() - Number(r.started_ms) - r.planned * MINUTE;
    if (await db.transaction((tx) => notifyOverbreak(tx, r.employee_id, r.event_id, over, r.piece ?? r.planned))) noticed += 1;
  }
  return { noticed };
}

/**
 * Every 30 minutes: a VA's request still waiting for the lead when its window is about to start (within 2 hours) or already has
 * goes to the lead again and to HR, once. A client's request still waiting for the VA is nudged the same way.
 */
export async function runExtraHoursReminders(now = new Date()): Promise<{ reminded: number }> {
  const soon = new Date(now.getTime() + 2 * 3_600_000);
  const due = (await db.execute(sql`
    select r.id, r.employee_id, r.status, r.filed_by, (extract(epoch from r.window_start) * 1000)::float8 as ws,
           e.user_id, e.legal_first_name as first, e.legal_last_name as last, e.preferred_name as preferred
    from time.extra_hours_requests r join core.employees e on e.id = r.employee_id
    where r.status in ('pending_lead', 'pending_confirm') and r.reminded_at is null and r.window_start < ${soon.toISOString()}::timestamptz`)) as unknown as {
    id: string; employee_id: string; status: string; filed_by: string; ws: number; user_id: string | null; first: string; last: string; preferred: string | null;
  }[];
  if (due.length === 0) return { reminded: 0 };
  const hr = await hrUserIds();
  let reminded = 0;
  for (const r of due) {
    await db.transaction(async (tx) => {
      const claimed = await tx.execute(sql`update time.extra_hours_requests set reminded_at = now() where id = ${r.id} and reminded_at is null returning 1`);
      if ((claimed as unknown as unknown[]).length === 0) return;
      reminded += 1;
      const name = reportName({ first: r.first, last: r.last, preferred: r.preferred });
      const when = formatInZone(Number(r.ws), undefined, "EEE MMM d, h:mm a");
      if (r.status === "pending_lead") {
        const chain = await timeChainUserIds(tx, r.employee_id);
        const targets = [...new Set([...chain.slice(0, 1), ...hr])].filter((id) => id !== r.user_id);
        await notify(tx, targets.map((userId) => ({ userId, kind: "extrahours.reminder", title: `${name}'s extra hours request is still waiting`, body: `The window starts ${when}.`, link: "/extra-hours" })));
      } else {
        const targets = [...new Set([...(r.user_id ? [r.user_id] : []), r.filed_by])];
        await notify(tx, targets.map((userId) => ({ userId, kind: "extrahours.reminder", title: `Extra hours for ${name} still need an answer`, body: `The window starts ${when}. Confirm or decline.`, link: "/extra-hours" })));
      }
    });
  }
  return { reminded };
}

/** Mondays at 8 AM Manila: HR gets last week's approved extra hours per client (by when each window started). */
export async function runWeeklyExtraHoursNotice(now = new Date()): Promise<{ clients: number }> {
  const zone = "Asia/Manila";
  const today = formatInZone(now, zone, "yyyy-MM-dd");
  const monday = addDays(today, -(((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7)));
  const from = addDays(monday, -7);
  const rows = (await db.execute(sql`
    select c.name, sum(r.minutes)::int as minutes, count(*)::int as n from time.extra_hours_requests r join core.clients c on c.id = r.client_id
    where r.status = 'approved' and (r.window_start at time zone 'Asia/Manila')::date >= ${from}::date and (r.window_start at time zone 'Asia/Manila')::date < ${monday}::date
    group by c.name order by sum(r.minutes) desc`)) as unknown as { name: string; minutes: number; n: number }[];
  if (rows.length === 0) return { clients: 0 };
  const fmtMinutes = (m: number) => `${Math.floor(m / 60)}h${m % 60 ? ` ${String(m % 60).padStart(2, "0")}m` : ""}`;
  const shown = rows.slice(0, 8).map((r) => `${r.name} ${fmtMinutes(r.minutes)}`).join(", ");
  const body = `${shown}${rows.length > 8 ? `, and ${rows.length - 8} more` : ""}.`;
  const hr = await hrUserIds();
  await notify(db, hr.map((userId) => ({ userId, kind: "extrahours.weekly", title: `Approved extra hours, week of ${from}`, body, link: "/extra-hours" })));
  return { clients: rows.length };
}

type Pending = { employeeId: string; name: string };

/** People whose finished days in a week are not all approved (or changed since), with each one's direct lead (null when nobody is above). */
async function pendingApprovals(weekStart: string, today: string): Promise<{ person: Pending; leadUserId: string | null }[]> {
  const days = (await attendanceRows(db, null, weekStart, addDays(weekStart, 6))).filter((d) => (d.sessions > 0 || d.scheduledMinutes !== null) && d.date < today);
  const ids = [...new Set(days.map((d) => d.employeeId))];
  if (ids.length === 0) return [];
  const approvals = await latestApprovals(db, ids, weekStart, addDays(weekStart, 6));
  const pendingIds = [...new Set(days.filter((d) => dayState(d, approvals.get(approvalKey(d.employeeId, d.date))) !== "approved").map((d) => d.employeeId))];
  const out: { person: Pending; leadUserId: string | null }[] = [];
  for (const id of pendingIds) {
    const [p] = (await db.execute(sql`select legal_first_name as first, legal_last_name as last, preferred_name as preferred from core.employees where id = ${id} and archived_at is null`)) as unknown as { first: string; last: string; preferred: string | null }[];
    if (!p) continue;
    out.push({ person: { employeeId: id, name: reportName({ first: p.first, last: p.last, preferred: p.preferred }) }, leadUserId: (await timeChainUserIds(db, id))[0] ?? null });
  }
  return out;
}

const lastWeekStart = (now: Date) => mondayOf(addDays(formatInZone(now, "Asia/Manila", "yyyy-MM-dd"), -7));

/** Mondays at 8 AM Manila: each lead is told how many of their people have unapproved hours from last week, so payroll is not short. */
export async function runLeadApprovalReminders(now = new Date()): Promise<{ leads: number }> {
  const weekStart = lastWeekStart(now);
  const pending = await pendingApprovals(weekStart, formatInZone(now, "Asia/Manila", "yyyy-MM-dd"));
  const byLead = new Map<string, number>();
  for (const p of pending) if (p.leadUserId) byLead.set(p.leadUserId, (byLead.get(p.leadUserId) ?? 0) + 1);
  const hr = await hrUserIds();
  const noLead = pending.filter((p) => !p.leadUserId).length;
  await notify(db, [...byLead.entries()].map(([userId, n]) => ({ userId, kind: "hours.approval_reminder", title: `${n} ${n === 1 ? "person has" : "people have"} hours waiting for your approval`, body: `Week of ${weekStart}. Approved hours are what HR exports for payroll.`, link: `/hours-review?rweek=${weekStart}` })));
  if (noLead > 0) await notify(db, hr.map((userId) => ({ userId, kind: "hours.approval_reminder", title: `${noLead} ${noLead === 1 ? "person has" : "people have"} no lead to approve their hours`, body: `Week of ${weekStart}. You approve these.`, link: `/hours-review?rweek=${weekStart}` })));
  return { leads: byLead.size };
}

/** Wednesdays at 8 AM Manila: HR gets who is still holding up last week's hours, by lead, before payroll runs short. */
export async function runHrApprovalSummary(now = new Date()): Promise<{ people: number }> {
  const weekStart = lastWeekStart(now);
  const pending = await pendingApprovals(weekStart, formatInZone(now, "Asia/Manila", "yyyy-MM-dd"));
  if (pending.length === 0) return { people: 0 };
  const byLead = new Map<string | null, number>();
  for (const p of pending) byLead.set(p.leadUserId, (byLead.get(p.leadUserId) ?? 0) + 1);
  const names = new Map<string, string>();
  for (const id of byLead.keys()) {
    if (!id) continue;
    const [e] = (await db.execute(sql`select legal_first_name as first, legal_last_name as last, preferred_name as preferred from core.employees where user_id = ${id} limit 1`)) as unknown as { first: string; last: string; preferred: string | null }[];
    names.set(id, e ? reportName({ first: e.first, last: e.last, preferred: e.preferred }) : "a lead");
  }
  const list = [...byLead.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([id, n]) => `${id ? names.get(id) : "no lead"} (${n})`).join(", ");
  const hr = await hrUserIds();
  await notify(db, hr.map((userId) => ({ userId, kind: "hours.approval_summary", title: `${pending.length} ${pending.length === 1 ? "person's" : "people's"} hours from last week are not approved`, body: `${list}${byLead.size > 8 ? ", and more" : ""}. Unapproved days are left out of the payroll export.`, link: "/attendance?tab=export" })));
  return { people: pending.length };
}
