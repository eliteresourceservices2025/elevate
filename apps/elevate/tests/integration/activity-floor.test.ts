import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { RoleSlug } from "@/lib/roles";

// The Live floor's "No tracker app" state, against a real database: who is clocked in with no connected computer.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));

const { db } = await import("@/lib/db");
const queries = await import("@/modules/activity/queries");

const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];
let counter = 0;

type Person = { user: { id: string; email: string; roles: RoleSlug[] }; employeeId: string };

async function person(roles: RoleSlug[], managerId?: string): Promise<Person> {
  const id = randomUUID();
  const email = `flr${Date.now().toString(36)}${counter++}@example.com`;
  await db.execute(sql`insert into core.users (id, email) values (${id}, ${email})`);
  for (const r of roles) await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${id}, ${r})`);
  const [e] = await rows<{ id: string }>(sql`insert into core.employees (legal_first_name, legal_last_name, work_email, status, user_id, manager_id) values ('Flo', 'Or', ${email}, 'active', ${id}, ${managerId ?? null}) returning id`);
  return { user: { id, email, roles }, employeeId: e.id };
}
const event = (p: Person, type: string, minutesAgo: number) =>
  db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, ${type}, now() - make_interval(mins => ${minutesAgo}::int))`);
const device = (p: Person, status: "active" | "revoked") =>
  db.execute(sql`insert into time.tracker_devices (employee_id, name, os, token_hash, status) values (${p.employeeId}, 'PC', 'windows', ${randomUUID()}, ${status})`);
const jibbleClock = (p: Person) =>
  db.execute(sql`insert into time.clock_source (employee_id, source, set_by) values (${p.employeeId}, 'jibble', ${randomUUID()})`);

async function withPolicy<T>(fn: () => Promise<T>): Promise<T> {
  const [p] = await rows<{ id: string }>(sql`select id from docs.policies where kind = 'monitoring'`);
  await db.execute(sql`update docs.policies set archived_at = null where id = ${p.id}`);
  await db.execute(sql`
    insert into docs.policy_versions (policy_id, version, body, status, requires_ack, published_by, published_at)
    select ${p.id}, coalesce(max(version), 0) + 1, 'Test monitoring policy', 'published', true, ${randomUUID()}, now() from docs.policy_versions where policy_id = ${p.id}`);
  try {
    return await fn();
  } finally {
    await db.execute(sql`update docs.policies set archived_at = now() where id = ${p.id}`);
  }
}

let lead: Person;
let working: Person;
let onBreak: Person;
let signedOut: Person;
let clockedOut: Person;
let jibble: Person;
let connected: Person;
let outsider: Person;
let hr: Person;

const floorFor = async (who: Person) => {
  current.user = who.user;
  return queries.listFloor({});
};
const mine = (list: Awaited<ReturnType<typeof queries.listFloor>>, p: Person) => list.find((r) => r.employeeId === p.employeeId);

beforeAll(async () => {
  lead = await person(["team_lead", "employee"]);
  hr = await person(["hr_admin", "employee"]);
  working = await person(["employee"], lead.employeeId);
  onBreak = await person(["employee"], lead.employeeId);
  signedOut = await person(["employee"], lead.employeeId);
  clockedOut = await person(["employee"], lead.employeeId);
  jibble = await person(["employee"], lead.employeeId);
  connected = await person(["employee"], lead.employeeId);
  outsider = await person(["employee"]);

  // Worked, took a break and came back: "Clocked in for" counts from the clock in, not from the end of the break.
  await event(working, "clock_in", 125);
  await event(working, "break_start", 60);
  await event(working, "break_end", 45);
  await event(onBreak, "clock_in", 90);
  await event(onBreak, "break_start", 10);
  await event(signedOut, "clock_in", 30);
  await device(signedOut, "revoked");
  await event(clockedOut, "clock_in", 200);
  await event(clockedOut, "clock_out", 20);
  await jibbleClock(jibble);
  await event(jibble, "clock_in", 30);
  await event(connected, "clock_in", 30);
  await device(connected, "active");
  await event(outsider, "clock_in", 30);
});

describe("clocked in with no connected computer", () => {
  it("is listed as no tracker app, working or on a break, including after a computer was signed out", async () => {
    const list = await withPolicy(() => floorFor(lead));
    expect(mine(list, working)).toMatchObject({ state: "no_app", onBreak: false, recordedToday: false });
    expect(mine(list, working)!.minutesInState).toBeGreaterThanOrEqual(124);
    expect(mine(list, working)!.minutesInState).toBeLessThanOrEqual(127);
    expect(mine(list, onBreak)).toMatchObject({ state: "no_app", onBreak: true });
    expect(mine(list, onBreak)!.minutesInState).toBeLessThanOrEqual(12);
    expect(mine(list, signedOut)?.state).toBe("no_app");
  });

  it("leaves out people who are clocked out or on the Jibble clock, and keeps a connected computer's state as before", async () => {
    const list = await withPolicy(() => floorFor(lead));
    expect(mine(list, clockedOut)).toBeUndefined();
    expect(mine(list, jibble)).toBeUndefined();
    expect(mine(list, connected)?.state).toBe("offline");
  });

  it("covers everyone the clock covers: probation and onboarding too, never someone separated", async () => {
    const setStatus = (status: string) => db.execute(sql`update core.employees set status = ${status} where id = ${working.employeeId}`);
    try {
      for (const status of ["probation", "onboarding"]) {
        await setStatus(status);
        expect(mine(await withPolicy(() => floorFor(lead)), working)?.state).toBe("no_app");
      }
      await setStatus("separated");
      expect(mine(await withPolicy(() => floorFor(lead)), working)).toBeUndefined();
    } finally {
      await setStatus("active");
    }
  });

  it("keeps to the viewer's reach: a lead their team, HR everyone", async () => {
    expect(mine(await withPolicy(() => floorFor(lead)), outsider)).toBeUndefined();
    expect(mine(await withPolicy(() => floorFor(hr)), outsider)?.state).toBe("no_app");
  });

  it("is not listed while no monitoring policy is published", async () => {
    const list = await floorFor(lead);
    expect(list.map((r) => r.employeeId)).toEqual([connected.employeeId]);
  });
});
