import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { makePerson, rows, sealed } from "./support-desk-helpers";

// The desk badge is read on every page by HR and leads, so its cost must not grow with the number of people who have a ticket.

const current = vi.hoisted(() => ({ user: null as unknown }));
const calls = vi.hoisted(() => ({ one: 0, many: 0 }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("@/modules/org/service", async (original) => {
  const real = await original<typeof import("@/modules/org/service")>();
  return {
    ...real,
    timeChainUserIds: vi.fn((...args: Parameters<typeof real.timeChainUserIds>) => {
      calls.one += 1;
      return real.timeChainUserIds(...args);
    }),
    timeChainsByEmployee: vi.fn((...args: Parameters<typeof real.timeChainsByEmployee>) => {
      calls.many += 1;
      return real.timeChainsByEmployee(...args);
    }),
  };
});

const queries = await import("@/modules/support/ticket-queries");
const org = await vi.importActual<typeof import("@/modules/org/service")>("@/modules/org/service");
const { db } = await import("@/lib/db");

async function team() {
  const top = await makePerson("sctop", { roles: ["team_lead", "employee"] });
  const lead = await makePerson("sclead", { roles: ["team_lead", "employee"], managerId: top.employeeId });
  const attendance = await makePerson("scatt", { roles: ["team_lead", "employee"] });
  const one = await makePerson("scone", { managerId: lead.employeeId });
  const two = await makePerson("sctwo", { managerId: lead.employeeId });
  await db.execute(sql`insert into core.attendance_leads (employee_id, lead_employee_id) values (${two.employeeId}, ${attendance.employeeId})`);
  return { top, lead, attendance, one, two };
}

describe("many people's time chains at once", () => {
  it("matches the single lookup, attendance lead first", async () => {
    const { top, lead, attendance, one, two } = await team();
    const chains = await org.timeChainsByEmployee(db, [one.employeeId, two.employeeId, top.employeeId]);
    expect(chains.get(one.employeeId)).toEqual([lead.user.id, top.user.id]);
    expect(chains.get(two.employeeId)).toEqual([attendance.user.id, lead.user.id, top.user.id]);
    expect(chains.get(top.employeeId)).toEqual([]);
    for (const person of [one, two, top]) expect(chains.get(person.employeeId)).toEqual(await org.timeChainUserIds(db, person.employeeId));
    expect((await org.timeChainsByEmployee(db, [])).size).toBe(0);
  });
});

describe("the desk badge", () => {
  it("looks up the chains once for everyone, not once per person", async () => {
    const { top, lead, one, two } = await team();
    for (const person of [one, two]) {
      const text = sealed();
      await rows(sql`
        insert into ops.support_tickets (id, requester_user_id, employee_id, category, route, status, subject_enc, body_enc, assignee_user_id, first_reply_due_at)
        values (${text.id}, ${person.user.id}, ${person.employeeId}, 'hours', 'lead', 'new', ${text.subject}, ${text.body}, ${lead.user.id}, now() - interval '1 hour') returning id`);
    }
    // The manager above sees both tickets, and both belong to the lead who can still handle them.
    current.user = top.user;
    calls.one = 0;
    calls.many = 0;
    expect(await queries.countDesk()).toEqual({ waiting: 0, overdue: 0 });
    expect(calls).toEqual({ one: 0, many: 1 });

    current.user = lead.user;
    expect(await queries.countDesk()).toEqual({ waiting: 2, overdue: 2 });
  });
});
