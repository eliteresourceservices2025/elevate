import { randomUUID } from "node:crypto";
import { formatInTimeZone } from "date-fns-tz";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The web header and the Tracker App against a real database: the same inputs for the running clock, and billable totals for today.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.11" }) }));

const { db } = await import("@/lib/db");
const { clockStateFor } = await import("@/modules/activity/ingest");
const { getClockStatus } = await import("@/modules/attendance/queries");
const { headerClock } = await import("@/modules/attendance/header-clock");

const MIN = 60_000;
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];
const hhmm = (ms: number) => formatInTimeZone(ms, "America/Phoenix", "HH:mm");

let rulesBefore: string | null = null;
beforeAll(async () => {
  [{ d: rulesBefore }] = await rows<{ d: string | null }>(sql`select time_rules_from::text as d from time.hours_settings where id = 1`);
  await db.execute(sql`update time.hours_settings set time_rules_from = current_date - 30 where id = 1`);
});
afterAll(async () => {
  await db.execute(sql`update time.hours_settings set time_rules_from = ${rulesBefore}::date where id = 1`);
});

/** A person with a four hour shift that started an hour ago, who clocked in ten minutes before it. */
async function earlyWorker() {
  const id = randomUUID();
  const email = `billable-${id.slice(0, 8)}@example.com`;
  await db.execute(sql`insert into core.users (id, email) values (${id}, ${email})`);
  await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${id}, 'employee')`);
  const [e] = await rows<{ id: string }>(sql`insert into core.employees (legal_first_name, legal_last_name, work_email, status, user_id) values ('Bill', 'Able', ${email}, 'active', ${id}) returning id`);
  const [client] = await rows<{ id: string }>(sql`insert into core.clients (name) values (${`Billable ${id.slice(0, 8)}`}) returning id`);
  await db.execute(sql`insert into core.client_assignments (employee_id, client_id, start_date) values (${e.id}, ${client.id}, current_date - 30)`);
  const start = Math.floor(Date.now() / MIN) * MIN - 60 * MIN;
  await db.execute(sql`insert into time.schedules (employee_id, effective_from, start_time, end_time, weekdays, break_minutes, zone)
    values (${e.id}, current_date - 20, ${hhmm(start)}, ${hhmm(start + 240 * MIN)}, array[1,2,3,4,5,6,7]::smallint[], 0, 'America/Phoenix')`);
  await db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at, client_id) values (${e.id}, 'clock_in', ${new Date(start - 10 * MIN).toISOString()}, ${client.id})`);
  current.user = { id, email, roles: ["employee"] };
  return { employeeId: e.id, clientId: client.id, start };
}

describe("the Tracker App and the web header", () => {
  it("get the same clock inputs, so they read the same numbers", async () => {
    const w = await earlyWorker();
    const web = (await getClockStatus())!;
    const app = await clockStateFor(w.employeeId);
    for (const at of [w.start - 5 * MIN, w.start + 30 * MIN, Date.now(), w.start + 239 * MIN]) {
      const { shift: webShift, ...webClock } = headerClock(web, at);
      const { shift: appShift, ...appClock } = headerClock({ ...app.header!, state: app.state }, at);
      expect(appClock).toEqual(webClock);
      expect(appShift?.finishMs).toBe(webShift?.finishMs);
    }
    expect(app.header!.shift).toMatchObject({ startMs: w.start, finishMs: w.start + 240 * MIN, countFromMs: w.start });
    expect(app.header!.zone).toBe(web.zone);
    expect(Math.abs(app.header!.serverNowMs - Date.now())).toBeLessThan(10_000);
  });

  it("count today from the shift start, not from the early clock-in", async () => {
    const w = await earlyWorker();
    const app = await clockStateFor(w.employeeId);
    expect(app.today.totalMs).toBeGreaterThanOrEqual(60 * MIN);
    expect(app.today.totalMs).toBeLessThanOrEqual(61 * MIN);
    expect(app.today.byWork).toEqual([{ clientId: w.clientId, projectId: null, ms: app.today.totalMs }]);
  });

  it("send only whole numbers, which is all the app can read", async () => {
    const w = await earlyWorker();
    await db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at, planned_break_minutes) values (${w.employeeId}, 'break_start', now() - interval '3.000457 minutes', 15)`);
    const header = (await clockStateFor(w.employeeId)).header!;
    const numbers = [header.serverNowMs, header.sessionStartMs, header.breakDoneMs, header.breakStartMs, header.shift?.startMs, header.shift?.finishMs, header.shift?.countFromMs];
    for (const type of ["break_end", "clock_out"]) await db.execute(sql`insert into time.clock_events (employee_id, type) values (${w.employeeId}, ${type})`);
    expect((await clockStateFor(w.employeeId)).header).toBeNull(); // nothing is running, so nothing to work out
    expect(numbers.every((n) => Number.isInteger(n))).toBe(true);
  });
});
