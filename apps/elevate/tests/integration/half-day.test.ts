import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RoleSlug } from "@/lib/roles";

// Half-day time off in attendance (design 2026-12-07): the rebuild, approval and cancellation, and auto-stop follow the half being worked.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.10" }) }));

const { db } = await import("@/lib/db");
const requests = await import("@/modules/timeoff/request-actions");
const jobs = await import("@/modules/attendance/jobs");
const { runAutoStop } = await import("@/modules/attendance/auto-stop");
const { setDocumentStorage } = await import("@/modules/documents/storage");
const { FakeStorage, PNG_BYTES } = await import("./fake-storage");

const fake = new FakeStorage();
setDocumentStorage(fake);

type TestUser = { id: string; email: string; roles: RoleSlug[] };
const PHX = "America/Phoenix";
const MIN = 60_000;
const DAY = 86_400_000;
let counter = 0;
const uniq = (p: string) => `${p}${Date.now().toString(36)}${counter++}`;
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];
const as = (u: TestUser) => {
  current.user = u;
};
const day = (offset: number) => formatInTimeZone(Date.now() + offset * DAY, PHX, "yyyy-MM-dd");
const at = (date: string, time: string) => fromZonedTime(`${date}T${time}:00`, PHX).toISOString();
/** A working day for leave counting: the schedules here cover every weekday, so only a checked holiday could get in the way (none are checked). */
const Y = day(-1);

async function makeUser(label: string, roles: RoleSlug[]): Promise<TestUser> {
  const id = randomUUID();
  const email = `${uniq(label)}@example.com`;
  await db.execute(sql`insert into core.users (id, email) values (${id}, ${email})`);
  for (const r of roles) await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${id}, ${r})`);
  return { id, email, roles };
}
async function person(label: string, shift: { start?: string; end?: string; breakMinutes?: number } = {}) {
  const user = await makeUser(label, ["employee"]);
  const [e] = await rows<{ id: string }>(sql`
    insert into core.employees (legal_first_name, legal_last_name, work_email, status, user_id)
    values (${label}, ${uniq(label)}, ${user.email}, 'active', ${user.id}) returning id`);
  await db.execute(sql`insert into time.schedules (employee_id, effective_from, start_time, end_time, weekdays, break_minutes, zone)
    values (${e.id}, ${day(-10)}::date, ${shift.start ?? "09:00"}, ${shift.end ?? "18:00"}, array[1,2,3,4,5,6,7]::smallint[], ${shift.breakMinutes ?? 60}, ${PHX})`);
  return { user, employeeId: e.id };
}
const event = (employeeId: string, type: string, when: string) => db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${employeeId}, ${type}, ${when})`);
const leaveType = async () => (await rows<{ id: string }>(sql`select id from time.leave_types where slug = 'unpaid_day'`))[0].id;
const approvedHalf = async (p: { user: TestUser; employeeId: string }, date: string, off: "first" | "second" | null, changedAt = new Date(Date.now() - DAY).toISOString()) =>
  db.execute(sql`insert into time.leave_requests (employee_id, leave_type_id, start_date, end_date, half_day, half_day_off, days, status, filed_by, step_started_on, updated_at)
    values (${p.employeeId}, ${await leaveType()}, ${date}::date, ${date}::date, true, ${off}, 0.5, 'approved', ${p.user.id}, current_date, ${changedAt})`);
const dayRow = async (employeeId: string, date = Y) =>
  (await rows<{ flags: string[]; scheduled_minutes: number; late_minutes: number; early_leave_minutes: number; extra_minutes: number }>(sql`
    select flags, scheduled_minutes, late_minutes, early_leave_minutes, extra_minutes from time.attendance_days where employee_id = ${employeeId} and date = ${date}::date`))[0];

let hr: TestUser;
let hr2: TestUser;
let rulesFrom: string | null = null;
beforeAll(async () => {
  hr = await makeUser("hr", ["hr_admin", "employee"]);
  hr2 = await makeUser("hrtwo", ["hr_admin", "employee"]);
  // The grace and billable rules start before the days these tests use.
  rulesFrom = (await rows<{ d: string | null }>(sql`select time_rules_from::text as d from time.hours_settings`))[0]?.d ?? null;
  await db.execute(sql`update time.hours_settings set time_rules_from = ${day(-10)}::date`);
});
afterAll(async () => {
  await db.execute(sql`update time.hours_settings set time_rules_from = ${rulesFrom}::date`);
});

describe("the nightly rebuild on a half day", () => {
  it("records no late, left early or extra for the half worked, and does for the same times with no leave", async () => {
    const morning = await person("HalfMorning");
    const afternoon = await person("HalfAfternoon");
    const noLeave = await person("HalfControl");
    await approvedHalf(morning, Y, "second");
    await approvedHalf(afternoon, Y, "first");
    for (const [p, from, to] of [[morning, "09:00", "13:00"], [afternoon, "14:00", "18:00"], [noLeave, "14:00", "18:00"]] as const) {
      await event(p.employeeId, "clock_in", at(Y, from));
      await event(p.employeeId, "clock_out", at(Y, to));
    }
    await jobs.rebuildAttendanceDays();
    for (const p of [morning, afternoon]) {
      const r = await dayRow(p.employeeId);
      expect(r).toMatchObject({ scheduled_minutes: 240, late_minutes: 0, early_leave_minutes: 0, extra_minutes: 0 });
      expect(r.flags.filter((f) => ["late", "left_early", "extra_hours"].includes(f))).toEqual([]);
    }
    expect(await dayRow(noLeave.employeeId)).toMatchObject({ scheduled_minutes: 480, late_minutes: 300 });
  });

  it("judges a half day with no half chosen on the hours alone", async () => {
    const p = await person("HalfLegacy");
    await approvedHalf(p, Y, null);
    await event(p.employeeId, "clock_in", at(Y, "14:00"));
    await event(p.employeeId, "clock_out", at(Y, "18:00"));
    await jobs.rebuildAttendanceDays();
    expect(await dayRow(p.employeeId)).toMatchObject({ scheduled_minutes: 480, late_minutes: 0, early_leave_minutes: 0 });
  });
});

describe("asking, approving and cancelling", () => {
  it("needs the half, keeps it, and re-judges a day already worked when approved or cancelled", async () => {
    const p = await person("HalfFiled");
    await event(p.employeeId, "clock_in", at(Y, "09:00"));
    await event(p.employeeId, "clock_out", at(Y, "13:00"));
    await jobs.rebuildAttendanceDays();
    expect(await dayRow(p.employeeId)).toMatchObject({ early_leave_minutes: 300 });

    as(hr);
    const ticket = await requests.requestLeaveEvidenceUpload({ mime: "image/png", size: PNG_BYTES.length, employeeId: p.employeeId });
    if (!ticket.ok) throw new Error(ticket.error);
    fake.put("employee-docs", ticket.data.path, PNG_BYTES);
    const ask = { leaveTypeId: await leaveType(), startDate: Y, endDate: Y, halfDay: true, employeeId: p.employeeId, evidenceIds: [ticket.data.id] };
    expect(await requests.requestLeave(ask)).toEqual({ ok: false, error: "Choose which half of the day you are taking off." });
    const made = await requests.requestLeave({ ...ask, halfDayOff: "second" });
    if (!made.ok) throw new Error(made.error);
    expect((await rows(sql`select half_day_off from time.leave_requests where id = ${made.data.id}`))[0]).toEqual({ half_day_off: "second" });

    as(hr2);
    expect(await requests.decideRequest({ requestId: made.data.id, decision: "approve" })).toEqual({ ok: true, data: undefined });
    expect(await dayRow(p.employeeId)).toMatchObject({ scheduled_minutes: 240, early_leave_minutes: 0 });

    expect(await requests.cancelRequest({ requestId: made.data.id, reason: "Filed by mistake" })).toEqual({ ok: true, data: undefined });
    expect(await dayRow(p.employeeId)).toMatchObject({ scheduled_minutes: 480, early_leave_minutes: 300 });
  });
});

describe("auto-stop on a half day", () => {
  /** An 8 hour shift with no break that started 5 hours ago, so the first half ended an hour ago. */
  async function running(label: string, changedAt?: string) {
    const start = Math.floor((Date.now() - 300 * MIN) / MIN) * MIN;
    const date = formatInTimeZone(start, PHX, "yyyy-MM-dd");
    const p = await person(label, { start: formatInTimeZone(start, PHX, "HH:mm"), end: formatInTimeZone(start + 480 * MIN, PHX, "HH:mm"), breakMinutes: 0 });
    await approvedHalf(p, date, "second", changedAt);
    await event(p.employeeId, "clock_in", new Date(start).toISOString());
    return { ...p, start };
  }
  const stoppedAt = async (employeeId: string) => (await rows<{ at: number }>(sql`select (extract(epoch from occurred_at) * 1000)::float8 as at from time.clock_events where employee_id = ${employeeId} and source = 'auto_stop' and type = 'clock_out'`))[0]?.at;

  it("stops the clock when the working half ends", async () => {
    const p = await running("HalfStop");
    expect(await runAutoStop(p.employeeId)).toEqual({ status: "stopped" });
    expect(await stoppedAt(p.employeeId)).toBe(p.start + 240 * MIN);
  });

  it("never stamps the stop before a half day approved while the person was working", async () => {
    const approvedAt = Date.now() - 10 * MIN;
    const p = await running("HalfStopLate", new Date(approvedAt).toISOString());
    expect(await runAutoStop(p.employeeId)).toEqual({ status: "stopped" });
    expect(await stoppedAt(p.employeeId)).toBe(approvedAt);
  });
});
