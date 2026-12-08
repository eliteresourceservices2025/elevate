import "server-only";
import { sql } from "drizzle-orm";
import type { db } from "@/lib/db";
import { DEFAULT_TIMEZONE } from "@/lib/time";
import { prefsFor } from "./service";
import { schedulesFor, withHalfDays, workingWeekdaysInZone, type HalfDayOff, type ScheduleLite } from "./schedule";

// Server-only helpers for schedules (not server actions, so they may take a transaction). Callers authorize first.

type Executor = Pick<typeof db, "execute" | "insert" | "select" | "update" | "delete">;

type Row = { effective_from: string; effective_to: string | null; start_time: string; end_time: string; weekdays: number[]; break_minutes: number; zone: string; id: string; client_id: string | null; allotted_minutes_per_day: number | null };
const toLite = (r: Row): ScheduleLite & { id: string } => ({ id: r.id, effectiveFrom: r.effective_from, effectiveTo: r.effective_to, startTime: r.start_time, endTime: r.end_time, weekdays: r.weekdays.map(Number), breakMinutes: Number(r.break_minutes), zone: r.zone, clientId: r.client_id, allottedMinutesPerDay: r.allotted_minutes_per_day === null ? null : Number(r.allotted_minutes_per_day) });

/** Every schedule a person has had, oldest first. */
export async function loadSchedules(executor: Executor, employeeId: string): Promise<(ScheduleLite & { id: string })[]> {
  const rows = (await executor.execute(sql`
    select id, effective_from::text, effective_to::text, start_time, end_time, weekdays, break_minutes, zone, client_id, allotted_minutes_per_day
    from time.schedules where employee_id = ${employeeId} and removed_at is null order by effective_from, start_time`)) as unknown as Row[];
  return rows.map(toLite);
}

/** Schedules of many people at once (people with none are simply missing). */
export async function loadSchedulesFor(executor: Executor, employeeIds: string[]): Promise<Map<string, (ScheduleLite & { id: string })[]>> {
  const out = new Map<string, (ScheduleLite & { id: string })[]>();
  if (employeeIds.length === 0) return out;
  const rows = (await executor.execute(sql`
    select employee_id, id, effective_from::text, effective_to::text, start_time, end_time, weekdays, break_minutes, zone, client_id, allotted_minutes_per_day
    from time.schedules where employee_id in (${sql.join(employeeIds.map((id) => sql`${id}`), sql`, `)}) and removed_at is null order by effective_from, start_time`)) as unknown as (Row & { employee_id: string })[];
  for (const r of rows) out.set(r.employee_id, [...(out.get(r.employee_id) ?? []), toLite(r)]);
  return out;
}

type ChangeRow = { employee_id: string; id: string; date: string; client_id: string | null; off: boolean; start_time: string; end_time: string; break_minutes: number; allotted_minutes_per_day: number | null; zone: string };
const isoDay = (date: string) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
const changeToLite = (r: ChangeRow): ScheduleLite & { id: string } => ({ id: r.id, effectiveFrom: r.date, effectiveTo: r.date, startTime: r.start_time, endTime: r.end_time, weekdays: [isoDay(r.date)], breakMinutes: Number(r.break_minutes), zone: r.zone, clientId: r.client_id, allottedMinutesPerDay: r.allotted_minutes_per_day === null ? null : Number(r.allotted_minutes_per_day), dayChange: true, off: r.off });

/** The live one-day changes of these people, as one-date schedule entries. */
export async function loadDayChangesFor(executor: Executor, employeeIds: string[]): Promise<Map<string, (ScheduleLite & { id: string })[]>> {
  const out = new Map<string, (ScheduleLite & { id: string })[]>();
  if (employeeIds.length === 0) return out;
  const rows = (await executor.execute(sql`
    select employee_id, id, date::text as date, client_id, off, start_time, end_time, break_minutes, allotted_minutes_per_day, zone
    from time.schedule_day_changes where employee_id in (${sql.join(employeeIds.map((id) => sql`${id}`), sql`, `)}) and removed_at is null order by date, start_time`)) as unknown as ChangeRow[];
  for (const r of rows) out.set(r.employee_id, [...(out.get(r.employee_id) ?? []), changeToLite(r)]);
  return out;
}

/** Approved half-day time off of these people: the date and which half is off. */
async function loadHalfDaysFor(executor: Executor, employeeIds: string[]): Promise<Map<string, Map<string, HalfDayOff>>> {
  const out = new Map<string, Map<string, HalfDayOff>>();
  if (employeeIds.length === 0) return out;
  const rows = (await executor.execute(sql`
    select employee_id, start_date::text as date, half_day_off from time.leave_requests
    where employee_id in (${sql.join(employeeIds.map((id) => sql`${id}`), sql`, `)}) and status = 'approved' and half_day`)) as unknown as { employee_id: string; date: string; half_day_off: "first" | "second" | null }[];
  for (const r of rows) out.set(r.employee_id, (out.get(r.employee_id) ?? new Map<string, HalfDayOff>()).set(r.date, r.half_day_off ?? "unknown"));
  return out;
}

/**
 * What ACTUALLY applies: the schedules plus the one-day changes, with approved half days cutting the shift to the half worked. Everything that
 * judges or limits work reads this; editing reads `loadSchedules`.
 */
export async function loadEffectiveSchedules(executor: Executor, employeeId: string): Promise<(ScheduleLite & { id: string })[]> {
  return (await loadEffectiveSchedulesFor(executor, [employeeId])).get(employeeId) ?? [];
}

export async function loadEffectiveSchedulesFor(executor: Executor, employeeIds: string[]): Promise<Map<string, (ScheduleLite & { id: string })[]>> {
  const base = await loadSchedulesFor(executor, employeeIds);
  for (const [id, changes] of await loadDayChangesFor(executor, employeeIds)) base.set(id, [...(base.get(id) ?? []), ...changes]);
  for (const [id, halfDays] of await loadHalfDaysFor(executor, employeeIds)) {
    const own = base.get(id);
    if (own) base.set(id, withHalfDays(own, halfDays));
  }
  return base;
}

/** When this person's schedules, day changes, hours per day or half days off were last added or changed (ms), or 0. */
export async function lastScheduleChangeMs(executor: Executor, employeeId: string): Promise<number> {
  const [row] = (await executor.execute(sql`
    select floor(extract(epoch from greatest(
      (select max(changed_at) from time.schedules where employee_id = ${employeeId}),
      (select max(greatest(created_at, removed_at)) from time.schedule_day_changes where employee_id = ${employeeId}),
      (select max(set_at) from time.daily_hours where employee_id = ${employeeId}),
      (select max(updated_at) from time.leave_requests where employee_id = ${employeeId} and half_day and status in ('approved', 'cancelled'))
    )) * 1000) as ms`)) as unknown as { ms: string | number | null }[];
  return Number(row?.ms ?? 0);
}

/** The time zone a new schedule starts with: the person's current client's zone, or the company zone. */
export async function defaultScheduleZone(executor: Executor, employeeId: string): Promise<string> {
  const [row] = (await executor.execute(sql`
    select c.time_zone from core.client_assignments a join core.clients c on c.id = a.client_id
    where a.employee_id = ${employeeId} and a.end_date is null and c.archived_at is null order by a.start_date desc limit 1`)) as unknown as { time_zone: string }[];
  return row?.time_zone ?? DEFAULT_TIMEZONE;
}

/**
 * The weekdays (JavaScript 0 = Sunday) the person works in their own zone on a date, from their schedule; undefined when they
 * have no schedule then, so leave counting falls back to Monday to Friday.
 */
export async function workingWeekdaysFor(executor: Executor, employeeId: string, onDate: string): Promise<ReadonlySet<number> | undefined> {
  const schedules = await loadSchedules(executor, employeeId);
  const current = schedulesFor(schedules, onDate);
  if (current.length === 0) return undefined;
  const zone = (await prefsFor(executor, employeeId)).zone;
  // A person with several schedules works the days of any of them.
  return new Set(current.flatMap((s) => [...workingWeekdaysInZone(s, zone)]));
}
