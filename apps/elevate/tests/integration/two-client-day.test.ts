import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RoleSlug } from "@/lib/roles";

// Two clients, one person, one day (reported 2026-12-10): the running clock counting the whole day, and an automatic stop that says which
// client is next.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.10" }) }));

const { db } = await import("@/lib/db");
const { runAutoStop } = await import("@/modules/attendance/auto-stop");
const { assignSchedule } = await import("@/modules/attendance/schedule-actions");
const { loadRunningClock } = await import("@/modules/attendance/current-shift");
const { loadRecentEvents } = await import("@/modules/attendance/service");
const { replayClock } = await import("@/modules/attendance/clock");

type TestUser = { id: string; email: string; roles: RoleSlug[] };
const MIN = 60_000;
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];

// A zone where it is about noon right now, so the shifts around "now" never cross midnight.
const offset = 12 - new Date().getUTCHours();
const NOON_ZONE = `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
const clockTime = (offsetMin: number) => formatInTimeZone(Date.now() + offsetMin * MIN, NOON_ZONE, "HH:mm");
const at = (offsetMin: number) => new Date(Date.now() + offsetMin * MIN).toISOString();

async function makeUser(roles: RoleSlug[]): Promise<TestUser> {
  const id = randomUUID();
  const email = `two-${id.slice(0, 12)}@example.com`;
  await db.execute(sql`insert into core.users (id, email) values (${id}, ${email})`);
  for (const r of roles) await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${id}, ${r})`);
  return { id, email, roles };
}

/** A person assigned to two clients, one of them in Eastern time. */
async function worker() {
  const user = await makeUser(["employee"]);
  const [e] = await rows<{ id: string }>(sql`insert into core.employees (legal_first_name, legal_last_name, work_email, status, user_id) values ('Two', ${`Clients ${user.id.slice(0, 8)}`}, ${user.email}, 'active', ${user.id}) returning id`);
  const client = async (name: string, zone: string) => {
    const [c] = await rows<{ id: string }>(sql`insert into core.clients (name, time_zone) values (${`${name} ${user.id.slice(0, 8)}`}, ${zone}) returning id`);
    await db.execute(sql`insert into core.client_assignments (employee_id, client_id, start_date) values (${e.id}, ${c.id}, current_date - 30)`);
    return c.id;
  };
  const first = await client("Journey", "America/New_York");
  const second = await client("Elite", "America/Phoenix");
  return { user, employeeId: e.id, first, second };
}

const clockEvent = (employeeId: string, type: string, when: string, clientId: string | null = null) =>
  db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at, client_id) values (${employeeId}, ${type}, ${when}, ${clientId})`);

const everyDay = [1, 2, 3, 4, 5, 6, 7];
const shift = (clientId: string, startMin: number, endMin: number) => ({ clientId, startTime: clockTime(startMin), endTime: clockTime(endMin), weekdays: everyDay, breakMinutes: 0 });

let hr: TestUser;
let rulesBefore: string | null;
beforeAll(async () => {
  [{ d: rulesBefore }] = await rows<{ d: string | null }>(sql`select time_rules_from::text as d from time.hours_settings where id = 1`);
  await db.execute(sql`update time.hours_settings set time_rules_from = current_date - 30 where id = 1`);
  hr = await makeUser(["hr_admin"]);
});
afterAll(async () => {
  await db.execute(sql`update time.hours_settings set time_rules_from = ${rulesBefore}::date where id = 1`);
});

describe("a new schedule's zone", () => {
  it("is the client's own when none is typed", async () => {
    const w = await worker();
    current.user = hr;
    const result = await assignSchedule({ employeeIds: [w.employeeId], effectiveFrom: formatInTimeZone(Date.now(), "America/Phoenix", "yyyy-MM-dd"), mode: "add", shifts: [{ clientId: w.first, startTime: "09:00", endTime: "13:00", weekdays: everyDay, breakMinutes: 0 }] });
    expect(result).toMatchObject({ ok: true });
    expect(await rows(sql`select zone from time.schedules where employee_id = ${w.employeeId}`)).toEqual([{ zone: "America/New_York" }]);
  });
});

describe("two back-to-back client shifts", () => {
  async function scheduled(startMin: number) {
    const w = await worker();
    await db.execute(sql`insert into time.clock_prefs (employee_id, time_zone) values (${w.employeeId}, ${NOON_ZONE}) on conflict (employee_id) do update set time_zone = excluded.time_zone`);
    current.user = hr;
    const result = await assignSchedule({
      employeeIds: [w.employeeId],
      effectiveFrom: formatInTimeZone(Date.now(), NOON_ZONE, "yyyy-MM-dd"),
      zone: NOON_ZONE,
      mode: "add",
      shifts: [shift(w.first, startMin, startMin + 120), shift(w.second, startMin + 120, startMin + 240)],
    });
    expect(result).toMatchObject({ ok: true });
    return w;
  }
  const running = async (employeeId: string) => loadRunningClock(employeeId, NOON_ZONE, replayClock(await loadRecentEvents(db, employeeId)));

  it("counts the whole day, finishes at the last shift and names the next client", async () => {
    const w = await scheduled(-180); // first: 3h to 1h ago, second: 1h ago to 1h ahead
    await clockEvent(w.employeeId, "clock_in", at(-180), w.first);
    await clockEvent(w.employeeId, "clock_out", at(-60));
    await clockEvent(w.employeeId, "clock_in", at(-30), w.second);
    const run = await running(w.employeeId);
    const counted = Date.now() - run.shift!.countFromMs!;
    expect(counted).toBeGreaterThan(148 * MIN);
    expect(counted).toBeLessThan(153 * MIN);
    expect(run.shift!.finishMs).toBeGreaterThan(Date.now() + 57 * MIN);
    expect(run.startedAtMs).toBeGreaterThan(Date.now() - 32 * MIN);
    expect(run.handover).toBeNull();
  });

  it("stops at the end of the first client's shift and says which client is next", async () => {
    const w = await scheduled(-150); // first ended 30 minutes ago
    await clockEvent(w.employeeId, "clock_in", at(-150), w.first);
    expect(await runAutoStop(w.employeeId)).toMatchObject({ status: "stopped" });
    const [notice] = await rows<{ body: string }>(sql`select body from ops.notifications where user_id = ${w.user.id} and kind = 'attendance.auto_stopped'`);
    expect(notice.body).toMatch(/^Your Journey .* hours ended\. Clock in for Elite .* now to continue\.$/);
  });
});
