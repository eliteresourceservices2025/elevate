import { randomUUID } from "node:crypto";
import { fromZonedTime } from "date-fns-tz";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RoleSlug } from "@/lib/roles";

// Real-database tests for schedules (Phase 2.5, part A): assigning them, the nightly flags against a shift (late, left early,
// extra hours, rest-day and holiday work, absent), the missed clock-out at shift end, and leave days that follow the schedule.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.10" }) }));

const { db } = await import("@/lib/db");
const { formatInZone } = await import("@/lib/time");
const scheduleActions = await import("@/modules/attendance/schedule-actions");
const { workingWeekdaysFor } = await import("@/modules/attendance/schedule-service");
const { describeSchedule, isoWeekday } = await import("@/modules/attendance/schedule");
const attendanceActions = await import("@/modules/attendance/actions");
const queries = await import("@/modules/attendance/queries");
const jobs = await import("@/modules/attendance/jobs");

type TestUser = { id: string; email: string; roles: RoleSlug[] };
const NO_ACCESS = "You do not have access to do that.";
const PHX = "America/Phoenix";
const DAY = 86_400_000;
const HOUR = 3_600_000;
const MIN = 60_000;
let counter = 0;
const uniq = (p: string) => `${p}${Date.now().toString(36)}${counter++}`;
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];
const as = (u: TestUser) => {
  current.user = u;
};
const day = (offset: number) => formatInZone(Date.now() + offset * DAY, PHX, "yyyy-MM-dd");
const at = (date: string, time: string) => fromZonedTime(`${date}T${time}:00`, PHX).toISOString();

async function makeUser(label: string, roles: RoleSlug[]): Promise<TestUser> {
  const id = randomUUID();
  const email = `${uniq(label)}@example.com`;
  await db.execute(sql`insert into core.users (id, email) values (${id}, ${email})`);
  for (const r of roles) await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${id}, ${r})`);
  return { id, email, roles };
}
async function person(label: string, opts: { managerId?: string; teamId?: string } = {}) {
  const user = await makeUser(label, ["employee"]);
  const [e] = await rows<{ id: string }>(sql`
    insert into core.employees (legal_first_name, legal_last_name, work_email, status, user_id, manager_id, team_id)
    values (${label}, ${uniq(label)}, ${user.email}, 'active', ${user.id}, ${opts.managerId ?? null}, ${opts.teamId ?? null}) returning id`);
  return { user, employeeId: e.id };
}
/** A schedule written directly (the action refuses start dates far in the past). */
const schedule = (employeeId: string, o: { start?: string; end?: string; weekdays?: number[]; breakMinutes?: number; zone?: string; from?: string } = {}) =>
  db.execute(sql`insert into time.schedules (employee_id, effective_from, start_time, end_time, weekdays, break_minutes, zone)
    values (${employeeId}, ${o.from ?? day(-10)}::date, ${o.start ?? "09:00"}, ${o.end ?? "17:00"}, ${sql.raw(`array[${(o.weekdays ?? [1, 2, 3, 4, 5, 6, 7]).join(",")}]::smallint[]`)}, ${o.breakMinutes ?? 60}, ${o.zone ?? PHX})`);
const event = (employeeId: string, type: string, when: string) => db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${employeeId}, ${type}, ${when})`);
const dayRow = async (employeeId: string, date: string) => (await rows<{ flags: string[]; scheduled_minutes: number | null; late_minutes: number; early_leave_minutes: number; extra_minutes: number; sessions: number; worked_minutes: number }>(sql`select flags, scheduled_minutes, late_minutes, early_leave_minutes, extra_minutes, sessions, worked_minutes from time.attendance_days where employee_id = ${employeeId} and date = ${date}::date`))[0];
const notes = (userId: string, kind: string) => rows(sql`select 1 from ops.notifications where user_id = ${userId} and kind = ${kind}`);

/** One shift pattern in the flat shape these tests read best in. */
const assignOne = ({ employeeIds, effectiveFrom, zone, mode, ...shift }: Record<string, unknown>) => scheduleActions.assignSchedule({ employeeIds, effectiveFrom, zone, mode, shifts: [shift] });
const idOf = async (employeeId: string) => (await rows<{ id: string }>(sql`select id from time.schedules where employee_id = ${employeeId} and removed_at is null order by effective_from desc limit 1`))[0].id;

let hr: TestUser;
beforeAll(async () => {
  hr = await makeUser("hr", ["hr_admin", "employee"]);
});

describe("assigning schedules", () => {
  const base = { effectiveFrom: day(0), startTime: "09:00", endTime: "17:00", weekdays: [1, 2, 3, 4, 5], breakMinutes: 60 };

  it("gives several people the same shift in each person's client zone, tells them, and audits it", async () => {
    const [client] = await rows<{ id: string }>(sql`insert into core.clients (name, time_zone) values (${uniq("Client ")}, 'America/New_York') returning id`);
    const ana = await person("SchAna");
    const ben = await person("SchBen");
    await db.execute(sql`insert into core.client_assignments (employee_id, client_id, start_date) values (${ana.employeeId}, ${client.id}, current_date - 30)`);
    as(hr);
    expect(await assignOne({ ...base, employeeIds: [ana.employeeId, ben.employeeId] })).toEqual({ ok: true, data: { assigned: 2 } });
    const zoneOf = async (id: string) => (await rows<{ zone: string; weekdays: number[]; break_minutes: number }>(sql`select zone, weekdays, break_minutes from time.schedules where employee_id = ${id}`))[0];
    expect(await zoneOf(ana.employeeId)).toMatchObject({ zone: "America/New_York", weekdays: [1, 2, 3, 4, 5], break_minutes: 60 });
    expect((await zoneOf(ben.employeeId)).zone).toBe("America/Phoenix"); // no client: the company zone
    expect(await notes(ana.user.id, "schedule.assigned")).toHaveLength(1);
    expect(await rows(sql`select 1 from ops.audit_log where action = 'schedule.assign' and target_id = ${ana.employeeId}`)).toHaveLength(1);
    const body = (await rows<{ body: string }>(sql`select body from ops.notifications where user_id = ${ana.user.id} and kind = 'schedule.assigned'`))[0].body;
    expect(body).toContain("Mon to Fri");
    expect(body).toContain(describeSchedule({ ...base, effectiveTo: null, zone: "America/New_York" }, base.effectiveFrom).manila);
  });

  it("replacing everything closes the old schedule the day before, and adding crossing hours is refused", async () => {
    const p = await person("SchChange");
    as(hr);
    expect((await assignOne({ ...base, effectiveFrom: day(-3), employeeIds: [p.employeeId], zone: PHX })).ok).toBe(true);
    expect((await assignOne({ ...base, effectiveFrom: day(2), startTime: "10:00", endTime: "18:00", employeeIds: [p.employeeId], zone: PHX, mode: "replace_all" })).ok).toBe(true);
    const list = await rows<{ effective_from: string; effective_to: string | null; start_time: string }>(sql`select effective_from::text, effective_to::text, start_time from time.schedules where employee_id = ${p.employeeId} order by effective_from`);
    expect(list).toEqual([
      { effective_from: day(-3), effective_to: day(1), start_time: "09:00" },
      { effective_from: day(2), effective_to: null, start_time: "10:00" },
    ]);
    // Adding hours that cross what they hold is refused
    const clash = await assignOne({ ...base, effectiveFrom: day(2), employeeIds: [p.employeeId] });
    expect(clash.ok).toBe(false);
    expect(!clash.ok && clash.error).toContain("overlaps another schedule");
    // The database itself refuses crossing hours on the same day
    await expect(schedule(p.employeeId, { from: day(5) })).rejects.toThrow();
  });

  it("is all or nothing, and checks dates, times and days", async () => {
    const a = await person("SchAllA");
    as(hr);
    expect((await assignOne({ ...base, employeeIds: [a.employeeId, randomUUID()] })).ok).toBe(false);
    expect(await rows(sql`select 1 from time.schedules where employee_id = ${a.employeeId}`)).toHaveLength(0);
    expect(await assignOne({ ...base, effectiveFrom: day(-8), employeeIds: [a.employeeId] })).toEqual({ ok: false, error: "A schedule cannot start more than 7 days ago." });
    for (const bad of [{ startTime: "9am" }, { endTime: "25:00" }, { weekdays: [] }, { weekdays: [8] }, { breakMinutes: 500 }, { zone: "Mars/Base" }, { employeeIds: [] }, { effectiveFrom: "tomorrow" }]) {
      expect((await assignOne({ ...base, employeeIds: [a.employeeId], ...bad })).ok).toBe(false);
    }
  });

  it("ends a schedule, and only HR and Super Admin can do either", async () => {
    const p = await person("SchEnd");
    as(hr);
    await assignOne({ ...base, effectiveFrom: day(-2), employeeIds: [p.employeeId], zone: PHX });
    const scheduleId = await idOf(p.employeeId);
    expect(await scheduleActions.removeSchedule({ scheduleId, lastDay: day(0) })).toEqual({ ok: true, data: { outcome: "ended" } });
    expect((await rows<{ effective_to: string }>(sql`select effective_to::text from time.schedules where employee_id = ${p.employeeId}`))[0].effective_to).toBe(day(0));
    expect(await rows(sql`select 1 from ops.notifications where user_id = ${p.user.id} and title = 'A schedule ended'`)).toHaveLength(1);
    expect((await scheduleActions.removeSchedule({ scheduleId, lastDay: day(0) })).ok).toBe(false); // already ends that day
    expect((await scheduleActions.removeSchedule({ scheduleId: randomUUID(), lastDay: day(0) })).ok).toBe(false);

    for (const role of ["team_lead", "recruiter", "executive", "employee"] as RoleSlug[]) {
      as(await makeUser("nosch", [role]));
      expect(await assignOne({ ...base, employeeIds: [p.employeeId] })).toEqual({ ok: false, error: NO_ACCESS });
      expect(await scheduleActions.removeSchedule({ scheduleId, lastDay: day(0) })).toEqual({ ok: false, error: NO_ACCESS });
      await expect(queries.listSchedules()).rejects.toThrow();
    }
  });

  it("lists everyone with their schedule or none, and shows a person their own", async () => {
    const has = await person("SchHas");
    const none = await person("SchNone");
    await schedule(has.employeeId, { zone: "America/New_York" });
    as(hr);
    const list = await queries.listSchedules();
    const mine = list.rows.find((r) => r.employeeId === has.employeeId)!;
    expect(mine.entries).toEqual([expect.objectContaining({ days: "Every day", status: "current", manilaRange: expect.stringContaining("PM") })]);
    expect(mine.chips.every((c) => c.shifts.length === 1)).toBe(true);
    expect(list.rows.find((r) => r.employeeId === none.employeeId)!.entries).toEqual([]);
    expect(list.withoutSchedule).toBeGreaterThanOrEqual(1);

    as(has.user);
    const week = await queries.getMyTime();
    expect(week?.schedules).toEqual([expect.objectContaining({ days: "Every day", zone: "America/New_York" })]);
    expect(week?.days.every((d) => d.shift !== null && d.scheduledMinutes === 420)).toBe(true);
    as(none.user);
    expect((await queries.getMyTime())?.schedules).toEqual([]);
  });

  it("gives each person their own schedule page, and a lead a read-only view of their team's", async () => {
    const lead = await person("PageLead");
    await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${lead.user.id}, 'team_lead')`);
    const mine = await person("PageMine", { managerId: lead.employeeId });
    const other = await person("PageOther");
    await schedule(mine.employeeId, { from: day(-30), zone: "America/New_York" });
    await db.execute(sql`update time.schedules set effective_to = ${day(-1)}::date where employee_id = ${mine.employeeId}`);
    await schedule(mine.employeeId, { from: day(0), start: "10:00", end: "18:00", zone: "America/New_York" });
    await db.execute(sql`update time.schedules set effective_to = ${day(19)}::date where employee_id = ${mine.employeeId} and effective_from = ${day(0)}::date`); // the next one starts on day 20
    await db.execute(sql`insert into time.schedules (employee_id, effective_from, start_time, end_time, weekdays, break_minutes, zone) values (${mine.employeeId}, ${day(20)}::date, '08:00', '16:00', array[1,2,3]::smallint[], 30, 'America/New_York')`);
    await schedule(other.employeeId);

    as(mine.user);
    const view = await queries.getMySchedule();
    const by = (status: string) => view?.entries.filter((e) => e.status === status);
    expect(by("current")).toEqual([expect.objectContaining({ days: "Every day", clientRange: "10:00 AM - 6:00 PM", zone: "America/New_York", breakMinutes: 60 })]);
    expect(by("upcoming")).toEqual([expect.objectContaining({ from: day(20), days: "Mon to Wed", breakMinutes: 30 })]);
    expect(by("past")).toEqual([expect.objectContaining({ from: day(-30), to: day(-1) })]);
    expect(view?.canManage).toBe(false);
    expect((await queries.getPersonSchedule(mine.employeeId)).canManage).toBe(false);
    await expect(queries.getPersonSchedule(other.employeeId)).rejects.toThrow(); // not their own
    await expect(queries.listTeamSchedules()).rejects.toThrow(); // an employee has no team view

    as({ ...lead.user, roles: ["team_lead", "employee"] });
    const team = await queries.listTeamSchedules();
    expect(team.rows.map((r) => r.employeeId)).toEqual([mine.employeeId]); // only their downline, not the other person
    expect(team.rows[0].entries.map((e) => e.status)).toEqual(["current", "upcoming"]);
    expect(team.rows[0].entries[0].manilaRange).toContain("PM");
    expect((await queries.getPersonSchedule(mine.employeeId)).canManage).toBe(false); // a lead reads their team
    await expect(queries.getPersonSchedule(other.employeeId)).rejects.toThrow();

    as(hr);
    await expect(queries.listTeamSchedules()).rejects.toThrow(); // HR uses the full list instead
    expect((await queries.getPersonSchedule(mine.employeeId)).canManage).toBe(true);
    await expect(queries.getPersonSchedule(randomUUID())).rejects.toThrow();

    const noRecord = await makeUser("PageNoRecord", ["employee"]);
    as(noRecord);
    expect(await queries.getMySchedule()).toBeNull();
  });
});

describe("nightly flags against a schedule", () => {
  const Y = day(-1);

  it("flags a late arrival past the grace, and not one inside it", async () => {
    const late = await person("FlagLate");
    const fine = await person("FlagFine");
    for (const p of [late, fine]) await schedule(p.employeeId);
    await event(late.employeeId, "clock_in", at(Y, "09:20"));
    await event(late.employeeId, "clock_out", at(Y, "17:20"));
    await event(fine.employeeId, "clock_in", at(Y, "09:08"));
    await event(fine.employeeId, "clock_out", at(Y, "17:00"));
    await jobs.rebuildAttendanceDays();
    expect(await dayRow(late.employeeId, Y)).toMatchObject({ scheduled_minutes: 420, late_minutes: 20 });
    expect((await dayRow(late.employeeId, Y)).flags).toContain("late");
    expect((await dayRow(fine.employeeId, Y)).flags).not.toContain("late");
    expect((await dayRow(fine.employeeId, Y)).late_minutes).toBe(0);
  });

  it("flags leaving early, and counts hours beyond the schedule as extra (a shifted day is not)", async () => {
    const early = await person("FlagEarly");
    const extra = await person("FlagExtra");
    const shifted = await person("FlagShifted");
    for (const p of [early, extra, shifted]) await schedule(p.employeeId);
    await event(early.employeeId, "clock_in", at(Y, "09:00"));
    await event(early.employeeId, "clock_out", at(Y, "15:00"));
    await event(extra.employeeId, "clock_in", at(Y, "09:00"));
    await event(extra.employeeId, "clock_out", at(Y, "19:00")); // 10 hours worked straight (no break pressed) in a 9 to 5 window: 2 hours past it
    await event(shifted.employeeId, "clock_in", at(Y, "10:00")); // an hour late and an hour past: 8 hours, exactly the 8 hour window
    await event(shifted.employeeId, "clock_out", at(Y, "18:00"));
    await jobs.rebuildAttendanceDays();
    const e = await dayRow(early.employeeId, Y);
    expect(e).toMatchObject({ early_leave_minutes: 120, extra_minutes: 0 });
    expect(e.flags).toContain("left_early");
    const x = await dayRow(extra.employeeId, Y);
    expect(x).toMatchObject({ extra_minutes: 120, worked_minutes: 600 }); // the unpaid break was not pressed, so its hour is window time, not extra
    expect(x.flags).toContain("extra_hours");
    const s = await dayRow(shifted.employeeId, Y);
    expect(s.late_minutes).toBe(60);
    expect(s.extra_minutes).toBe(0); // worked the 8 hour window straight through: the unused hour of break is not extra
  });

  it("counts work on a rest day or a holiday in full", async () => {
    const rest = await person("FlagRest");
    const hol = await person("FlagHol");
    const wd = isoWeekday(Y);
    await schedule(rest.employeeId, { weekdays: [1, 2, 3, 4, 5, 6, 7].filter((n) => n !== wd) });
    await schedule(hol.employeeId);
    await event(rest.employeeId, "clock_in", at(Y, "10:00"));
    await event(rest.employeeId, "clock_out", at(Y, "14:00"));
    await event(hol.employeeId, "clock_in", at(Y, "09:00"));
    await event(hol.employeeId, "clock_out", at(Y, "13:00"));
    // First with no holiday: the rest day person worked on a day off
    await jobs.rebuildAttendanceDays();
    const r = await dayRow(rest.employeeId, Y);
    expect(r).toMatchObject({ extra_minutes: 240, scheduled_minutes: null });
    expect(r.flags).toEqual(expect.arrayContaining(["rest_day_work", "extra_hours"]));
    expect((await dayRow(hol.employeeId, Y)).flags).not.toContain("holiday_work");

    // Then the same day becomes a public holiday: working it counts in full, and being late no longer applies
    const name = uniq("Test holiday ");
    await db.execute(sql`insert into time.holidays (calendar, date, name, kind, verified) values ('PH', ${Y}::date, ${name}, 'other', true)`);
    try {
      await jobs.rebuildAttendanceDays();
    } finally {
      await db.execute(sql`delete from time.holidays where name = ${name}`);
    }
    const h = await dayRow(hol.employeeId, Y);
    expect(h.extra_minutes).toBe(240);
    expect(h.flags).toEqual(expect.arrayContaining(["holiday_work", "extra_hours"]));
    expect(h.flags).not.toContain("late");
  });

  it("flags nothing against a schedule for people who have none", async () => {
    const p = await person("FlagNoSched");
    await event(p.employeeId, "clock_in", at(Y, "02:00"));
    await event(p.employeeId, "clock_out", at(Y, "14:00"));
    await jobs.rebuildAttendanceDays();
    const r = await dayRow(p.employeeId, Y);
    expect(r).toMatchObject({ scheduled_minutes: null, late_minutes: 0, extra_minutes: 0 });
    expect(r.flags.filter((f) => ["late", "left_early", "extra_hours", "rest_day_work", "absent"].includes(f))).toEqual([]);
  });

  it("flags a scheduled day with no clocking as absent, but not on leave, a holiday, a rest day or today, and takes it off when things change", async () => {
    const gone = await person("AbsentGone");
    const onLeave = await person("AbsentLeave");
    const restDay = await person("AbsentRest");
    const wd = isoWeekday(Y);
    await schedule(gone.employeeId);
    await schedule(onLeave.employeeId);
    await schedule(restDay.employeeId, { weekdays: [1, 2, 3, 4, 5, 6, 7].filter((n) => n !== wd) });
    const [type] = await rows<{ id: string }>(sql`select id from time.leave_types where slug = 'unpaid_day'`);
    await db.execute(sql`insert into time.leave_requests (employee_id, leave_type_id, start_date, end_date, half_day, days, status, filed_by, step_started_on)
      values (${onLeave.employeeId}, ${type.id}, ${Y}::date, ${Y}::date, false, 1, 'approved', ${onLeave.user.id}, current_date)`);

    await jobs.rebuildAttendanceDays();
    expect(await dayRow(gone.employeeId, Y)).toMatchObject({ flags: ["absent"], sessions: 0, scheduled_minutes: 420 });
    expect(await dayRow(gone.employeeId, day(0))).toBeUndefined(); // today is not over
    expect(await dayRow(onLeave.employeeId, Y)).toBeUndefined();
    expect(await dayRow(restDay.employeeId, Y)).toBeUndefined();

    // A correction later shows they did work: the next rebuild takes the flag off
    await event(gone.employeeId, "clock_in", at(Y, "09:00"));
    await event(gone.employeeId, "clock_out", at(Y, "17:00"));
    await jobs.rebuildAttendanceDays();
    expect((await dayRow(gone.employeeId, Y)).flags).not.toContain("absent");
    expect((await dayRow(gone.employeeId, Y)).sessions).toBe(1);

    // The lead sees it in the flags list
    const lead = await person("AbsentLead");
    await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${lead.user.id}, 'team_lead')`);
    const boss = await person("AbsentBoss");
    await schedule(boss.employeeId);
    await db.execute(sql`update core.employees set manager_id = ${lead.employeeId} where id = ${boss.employeeId}`);
    await jobs.rebuildAttendanceDays();
    as({ ...lead.user, roles: ["team_lead", "employee"] });
    const flagged = (await queries.listFlags()).rows.find((r) => r.employeeId === boss.employeeId && r.flags.includes("absent"));
    expect(flagged).toBeDefined();
  });
});

describe("bounded historical attendance reconciliation", () => {
  const now = new Date("2026-10-14T18:00:00Z");
  const from = "2026-10-05";
  const to = "2026-10-07";

  it("uses event-derived hours and the clients assigned on each historical holiday", async () => {
    const p = await person("HistHoliday");
    const [client] = await rows<{ id: string }>(sql`insert into core.clients (name, holiday_calendar) values (${uniq("History clinic ")}, 'US') returning id`);
    await db.execute(sql`insert into core.client_assignments (employee_id, client_id, start_date, end_date)
      values (${p.employeeId}, ${client.id}, '2026-10-05', '2026-10-06')`);
    await db.execute(sql`insert into time.schedules (employee_id, effective_from, effective_to, start_time, end_time, weekdays, break_minutes, zone)
      values (${p.employeeId}, '2026-10-05', '2026-10-07', '09:00', '17:00', array[1,2,3,4,5]::smallint[], 60, ${PHX})`);
    const h1 = uniq("Historical US holiday ");
    const h2 = uniq("After assignment ");
    await db.execute(sql`insert into time.holidays (calendar, date, name, kind, verified) values ('US', '2026-10-06', ${h1}, 'other', true), ('US', '2026-10-07', ${h2}, 'other', true)`);
    await event(p.employeeId, "clock_in", at("2026-10-06", "09:00"));
    await event(p.employeeId, "clock_out", at("2026-10-06", "13:00"));
    try {
      expect(await jobs.rebuildHistoricalAttendanceDays(p.employeeId, from, to, now)).toMatchObject({ people: 1 });
      expect(await dayRow(p.employeeId, from)).toMatchObject({ flags: ["absent"], sessions: 0 });
      expect(await dayRow(p.employeeId, "2026-10-06")).toMatchObject({ sessions: 1, worked_minutes: 240, extra_minutes: 240 });
      expect((await dayRow(p.employeeId, "2026-10-06")).flags).toContain("holiday_work");
      expect((await dayRow(p.employeeId, to)).flags).toContain("absent"); // client's assignment had ended
      await jobs.rebuildHistoricalAttendanceDays(p.employeeId, from, to, now);
      expect((await dayRow(p.employeeId, "2026-10-06")).flags.filter((f) => f === "holiday_work")).toHaveLength(1);
      await db.execute(sql`update core.client_assignments set end_date = '2026-10-05' where employee_id = ${p.employeeId}`);
      await jobs.rebuildHistoricalAttendanceDays(p.employeeId, from, to, now);
      const changed = await dayRow(p.employeeId, "2026-10-06");
      expect(changed).toMatchObject({ sessions: 1, worked_minutes: 240, extra_minutes: 0 });
      expect(changed.flags).not.toContain("holiday_work");
    } finally {
      await db.execute(sql`delete from time.holidays where name in (${h1}, ${h2})`);
    }
  });

  it("removes absence-only rows when the shift no longer applies, without touching unrelated dates", async () => {
    const p = await person("HistStale");
    await db.execute(sql`insert into time.schedules (employee_id, effective_from, effective_to, start_time, end_time, weekdays, break_minutes, zone)
      values (${p.employeeId}, '2026-10-05', '2026-10-07', '09:00', '17:00', array[1,2,3,4,5]::smallint[], 60, ${PHX})`);
    await jobs.rebuildHistoricalAttendanceDays(p.employeeId, from, to, now);
    expect((await dayRow(p.employeeId, to)).flags).toContain("absent");
    await db.execute(sql`update time.schedules set effective_to = '2026-10-06' where employee_id = ${p.employeeId}`);
    await jobs.rebuildHistoricalAttendanceDays(p.employeeId, from, to, now);
    expect(await dayRow(p.employeeId, to)).toBeUndefined();
    expect((await dayRow(p.employeeId, from)).flags).toContain("absent");
    const other = await person("HistIsolated");
    await db.execute(sql`insert into time.schedules (employee_id, effective_from, effective_to, start_time, end_time, weekdays, break_minutes, zone)
      values (${other.employeeId}, '2026-10-05', '2026-10-07', '09:00', '17:00', array[1,2,3,4,5]::smallint[], 60, ${PHX})`);
    await jobs.rebuildHistoricalAttendanceDays(p.employeeId, from, to, now);
    expect(await dayRow(other.employeeId, from)).toBeUndefined();
  });

  it("fails closed when a clock session crosses the bounded event-read boundary", async () => {
    const p = await person("HistBoundary");
    await event(p.employeeId, "clock_in", at("2026-10-02", "09:00"));
    await expect(jobs.rebuildHistoricalAttendanceDays(p.employeeId, from, to, now)).rejects.toThrow("crosses the reconciliation boundary");
    expect(await dayRow(p.employeeId, from)).toBeUndefined();
  });

  it("refuses other months, future days, reversed dates, and malformed identifiers", async () => {
    const p = await person("HistBounds");
    for (const [id, start, end] of [
      [p.employeeId, "2026-09-30", "2026-10-01"],
      [p.employeeId, "2026-10-03", "2026-10-02"],
      [p.employeeId, "2026-10-01", "2026-10-14"],
      ["not-an-id", from, to],
    ]) await expect(jobs.rebuildHistoricalAttendanceDays(id, start, end, now)).rejects.toThrow();
  });
});

describe("a session left open past the shift", () => {
  const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);

  it("tells the person and their lead once the shift is over by more than the grace, and not before", async () => {
    const lead = await person("OpenLead");
    await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${lead.user.id}, 'team_lead')`);
    const late = await person("OpenLate", { managerId: lead.employeeId });
    const inside = await person("OpenInside", { managerId: lead.employeeId });
    const grace = await person("OpenGrace", { managerId: lead.employeeId });
    const free = await person("OpenNoSchedule", { managerId: lead.employeeId });
    const now = Date.now();
    // Everyone works in UTC here so the shift times can be written from the clock directly
    for (const p of [late, inside, grace, free]) await db.execute(sql`insert into time.clock_prefs (employee_id, time_zone) values (${p.employeeId}, 'UTC')`);
    await schedule(late.employeeId, { start: hhmm(now - 5 * HOUR), end: hhmm(now - 3 * HOUR), zone: "UTC", breakMinutes: 0 }); // ended 3 hours ago
    await schedule(inside.employeeId, { start: hhmm(now - 3 * HOUR), end: hhmm(now + 2 * HOUR), zone: "UTC", breakMinutes: 0 }); // still on shift
    await schedule(grace.employeeId, { start: hhmm(now - 4 * HOUR), end: hhmm(now - 30 * MIN), zone: "UTC", breakMinutes: 0 }); // ended 30 minutes ago: inside the 60 minute grace
    await event(late.employeeId, "clock_in", new Date(now - 5 * HOUR).toISOString());
    await event(inside.employeeId, "clock_in", new Date(now - 3 * HOUR).toISOString());
    await event(grace.employeeId, "clock_in", new Date(now - 4 * HOUR).toISOString());
    await event(free.employeeId, "clock_in", new Date(now - 5 * HOUR).toISOString()); // no schedule and under 12 hours: nothing

    const run = await jobs.runMissedClockouts(new Date(now));
    expect(run.noticed).toBeGreaterThanOrEqual(1);
    expect(await notes(late.user.id, "attendance.missed_clockout")).toHaveLength(1);
    expect((await rows<{ body: string }>(sql`select body from ops.notifications where user_id = ${late.user.id} and kind = 'attendance.missed_clockout'`))[0].body).toContain("Your shift ended at");
    expect(await notes(lead.user.id, "attendance.missed_clockout_lead")).toHaveLength(1);
    for (const p of [inside, grace, free]) expect(await notes(p.user.id, "attendance.missed_clockout")).toHaveLength(0);

    // Once per session, and later the 12 hour backstop does not tell them again
    expect((await jobs.runMissedClockouts(new Date(now + 20 * HOUR))).noticed).toBeGreaterThanOrEqual(0);
    expect(await notes(late.user.id, "attendance.missed_clockout")).toHaveLength(1);
    expect(await notes(free.user.id, "attendance.missed_clockout")).toHaveLength(1); // the backstop still catches people with no schedule
  });
});

describe("leave days follow the schedule", () => {
  it("gives the weekdays a person works in their own zone, or nothing when they have no schedule", async () => {
    const p = await person("LeaveDays");
    const none = await person("LeaveNone");
    await schedule(p.employeeId, { weekdays: [2, 3, 4, 5, 6], zone: PHX }); // Tuesday to Saturday
    expect(await workingWeekdaysFor(db, none.employeeId, day(0))).toBeUndefined();
    const set = await workingWeekdaysFor(db, p.employeeId, day(0));
    expect([...set!].sort()).toEqual([2, 3, 4, 5, 6]); // JavaScript days: Tue..Sat
    expect(await workingWeekdaysFor(db, p.employeeId, day(-30))).toBeUndefined(); // before the schedule started
  });

  it("counts a request's days from the person's working days", async () => {
    const { requestDays } = await import("@/modules/timeoff/workdays");
    const sunToThu = new Set([0, 1, 2, 3, 4]);
    // 2026-10-09 is a Friday and 2026-10-10 a Saturday: both are rest days for a Sun-Thu person, but Friday counts by default
    expect(requestDays("2026-10-09", "2026-10-10", false, new Set(), sunToThu)).toBe(0);
    expect(requestDays("2026-10-09", "2026-10-10", false, new Set())).toBe(1);
    expect(requestDays("2026-10-09", "2026-10-12", false, new Set(), sunToThu)).toBe(2); // Sunday and Monday
    expect(requestDays("2026-10-11", "2026-10-11", true, new Set(), sunToThu)).toBe(0.5); // a half day on a working Sunday
  });
});

describe("grace and billable timesheets", () => {
  const rulesFrom = (date: string) => db.execute(sql`update time.hours_settings set time_rules_from = ${date}::date where id = 1`);
  const billed = async (employeeId: string, date: string) =>
    (await rows<{ first_in: string; last_out: string; actual_first_in: string | null; actual_last_out: string | null; worked_minutes: number; actual_worked_minutes: number | null; grace_minutes: number | null; late_minutes: number; early_leave_minutes: number; overbreak_minutes: number; flags: string[] }>(sql`
      select first_in, last_out, actual_first_in, actual_last_out, worked_minutes, actual_worked_minutes, grace_minutes, late_minutes, early_leave_minutes, overbreak_minutes, flags
      from time.attendance_days where employee_id = ${employeeId} and date = ${date}::date`))[0];
  const iso = (v: string | null) => (v === null ? null : new Date(v).toISOString());
  const breakStart = (employeeId: string, when: string, planned: number) => db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at, planned_break_minutes) values (${employeeId}, 'break_start', ${when}, ${planned})`);
  let original: string;
  beforeAll(async () => {
    original = (await rows<{ d: string }>(sql`select time_rules_from::text as d from time.hours_settings where id = 1`))[0].d;
  });
  afterAll(async () => {
    await rulesFrom(original);
  });

  it("is switched on by the migration, from the day it ran", () => {
    expect(original).toBe(day(0));
  });

  it("stores billable times beside the recorded ones, with the finish moved by a start within grace", async () => {
    await rulesFrom(day(-30));
    const p = await person("GraceSlide");
    await schedule(p.employeeId);
    const Y = day(-1);
    await event(p.employeeId, "clock_in", at(Y, "09:04"));
    await breakStart(p.employeeId, at(Y, "12:00"), 60);
    await event(p.employeeId, "break_end", at(Y, "13:00"));
    await event(p.employeeId, "clock_out", at(Y, "17:04"));
    await jobs.rebuildAttendanceDays();
    const r = await billed(p.employeeId, Y);
    expect(r).toMatchObject({ worked_minutes: 420, actual_worked_minutes: 420, grace_minutes: 4, late_minutes: 0, early_leave_minutes: 0, overbreak_minutes: 0 });
    expect([iso(r.first_in), iso(r.last_out)]).toEqual([at(Y, "09:00"), at(Y, "17:00")]);
    expect([iso(r.actual_first_in), iso(r.actual_last_out)]).toEqual([at(Y, "09:04"), at(Y, "17:04")]);
    expect(r.flags).not.toContain("late");
  });

  it("does not count early waiting, and records lateness and overbreak past five minutes", async () => {
    await rulesFrom(day(-30));
    const early = await person("GraceEarly");
    const late = await person("GraceLate");
    for (const p of [early, late]) await schedule(p.employeeId);
    const Y = day(-1);
    await event(early.employeeId, "clock_in", at(Y, "08:50"));
    await event(early.employeeId, "clock_out", at(Y, "17:00"));
    await event(late.employeeId, "clock_in", at(Y, "09:06"));
    await breakStart(late.employeeId, at(Y, "12:00"), 30);
    await event(late.employeeId, "break_end", at(Y, "12:37"));
    await event(late.employeeId, "clock_out", at(Y, "17:00"));
    await jobs.rebuildAttendanceDays();
    expect(await billed(early.employeeId, Y)).toMatchObject({ late_minutes: 0, actual_worked_minutes: 490 });
    expect(iso((await billed(early.employeeId, Y)).first_in)).toBe(at(Y, "09:00"));
    const r = await billed(late.employeeId, Y);
    expect(r).toMatchObject({ late_minutes: 6, overbreak_minutes: 7, grace_minutes: 0 });
    expect(r.flags).toEqual(expect.arrayContaining(["late", "overbreak"]));
  });

  it("marks no grace for a person with no fixed shift, so payroll adds no over break for them", async () => {
    await rulesFrom(day(-30));
    const p = await person("GraceNoShift");
    const Y = day(-1);
    await event(p.employeeId, "clock_in", at(Y, "09:00"));
    await breakStart(p.employeeId, at(Y, "12:00"), 30);
    await event(p.employeeId, "break_end", at(Y, "12:50"));
    await event(p.employeeId, "clock_out", at(Y, "15:00"));
    await jobs.rebuildAttendanceDays();
    expect(await billed(p.employeeId, Y)).toMatchObject({ grace_minutes: null, overbreak_minutes: 20 });
  });

  it("leaves days before the start as they were, on the team's own grace", async () => {
    await rulesFrom(day(0));
    const [d] = await rows<{ id: string }>(sql`insert into core.departments (name) values (${uniq("Dept ")}) returning id`);
    const [t] = await rows<{ id: string }>(sql`insert into core.teams (department_id, name) values (${d.id}, ${uniq("Team ")}) returning id`);
    await db.execute(sql`insert into time.clock_rules (team_id, late_grace_minutes) values (${t.id}, 20)`);
    const p = await person("GraceOld", { teamId: t.id });
    await schedule(p.employeeId);
    const Y = day(-1);
    await event(p.employeeId, "clock_in", at(Y, "09:15"));
    await event(p.employeeId, "clock_out", at(Y, "17:15"));
    await jobs.rebuildAttendanceDays();
    const r = await billed(p.employeeId, Y);
    expect(r).toMatchObject({ late_minutes: 0, actual_first_in: null, grace_minutes: null });
    expect(iso(r.first_in)).toBe(at(Y, "09:15"));
  });
});

describe("ending schedules for many people", () => {
  it("ends the current schedule of everyone selected, skips people with none, keeps the history, rebuilds days and tells each person", async () => {
    const hrUser = await makeUser("EndHr", ["hr_admin", "employee"]);
    const a = await person("EndA");
    const b = await person("EndB");
    const none = await person("EndNone");
    as(hrUser);
    for (const p of [a, b]) {
      await db.execute(sql`insert into time.schedules (employee_id, effective_from, start_time, end_time, weekdays, break_minutes, zone) values (${p.employeeId}, current_date - 20, '09:00', '17:00', array[1,2,3,4,5]::smallint[], 60, 'America/Phoenix')`);
    }
    const today = formatInZone(Date.now(), "America/Phoenix", "yyyy-MM-dd");
    const result = await scheduleActions.endSchedules({ employeeIds: [a.employeeId, b.employeeId, none.employeeId], endDate: today });
    expect(result).toEqual({ ok: true, data: { ended: 2, skipped: 1 } });
    const ended = await rows<{ effective_to: string }>(sql`select effective_to::text as effective_to from time.schedules where employee_id in (${a.employeeId}, ${b.employeeId})`);
    expect(ended.map((r) => r.effective_to)).toEqual([today, today]); // nothing deleted, closed on that day
    expect(await rows(sql`select 1 from ops.audit_log where action = 'schedule.end' and target_id = ${a.employeeId}`)).toHaveLength(1);
    expect(await rows(sql`select 1 from ops.notifications where user_id = ${a.user.id} and kind = 'schedule.assigned'`)).toHaveLength(1);
    // Ending again changes nothing
    expect(await scheduleActions.endSchedules({ employeeIds: [a.employeeId], endDate: today })).toEqual({ ok: true, data: { ended: 0, skipped: 1 } });
  });

  it("refuses a date too far back, a person whose next schedule starts later, nobody selected, and anyone but HR", async () => {
    const hrUser = await makeUser("EndHr2", ["hr_admin", "employee"]);
    const p = await person("EndLater");
    const today = formatInZone(Date.now(), "America/Phoenix", "yyyy-MM-dd");
    await db.execute(sql`insert into time.schedules (employee_id, effective_from, effective_to, start_time, end_time, weekdays, break_minutes, zone) values (${p.employeeId}, current_date - 20, current_date + 4, '09:00', '17:00', array[1,2,3,4,5]::smallint[], 60, 'America/Phoenix')`);
    await db.execute(sql`insert into time.schedules (employee_id, effective_from, start_time, end_time, weekdays, break_minutes, zone) values (${p.employeeId}, current_date + 5, '10:00', '18:00', array[1,2,3,4,5]::smallint[], 60, 'America/Phoenix')`);
    as(hrUser);
    const tooOld = await scheduleActions.endSchedules({ employeeIds: [p.employeeId], endDate: formatInZone(Date.now() - 30 * 86_400_000, "America/Phoenix", "yyyy-MM-dd") });
    expect(!tooOld.ok && tooOld.error).toContain("cannot end more than");
    const later = await scheduleActions.endSchedules({ employeeIds: [p.employeeId], endDate: today });
    expect(!later.ok && later.error).toContain("starts");
    expect((await scheduleActions.endSchedules({ employeeIds: [], endDate: today })).ok).toBe(false);
    for (const role of ["team_lead", "employee", "executive"] as const) {
      as(await makeUser("EndNo", [role]));
      expect(await scheduleActions.endSchedules({ employeeIds: [p.employeeId], endDate: today })).toEqual({ ok: false, error: "You do not have access to do that." });
    }
  });
});
