import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { FakeStorage, PNG_BYTES } from "./fake-storage";
import { makePerson, makeUser, noticesFor, rows, sealed, uniq, type Person, type TestUser } from "./support-desk-helpers";

// The points left open by the Support desk's review, on a real database.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.44" }) }));

const { setDocumentStorage } = await import("@/modules/documents/storage");
const actions = await import("@/modules/support/ticket-actions");
const queries = await import("@/modules/support/ticket-queries");
const jobs = await import("@/modules/support/jobs");

const fake = new FakeStorage();
const DAY = 86_400_000;
const as = (u: TestUser) => {
  current.user = u;
};

let hr: Person;
let agent: Person;
let lead: Person;
beforeAll(async () => {
  setDocumentStorage(fake);
  hr = await makePerson("sfuhr", { roles: ["hr_admin", "employee"] });
  agent = await makePerson("sfuagent", { agent: true });
  lead = await makePerson("sfulead", { roles: ["team_lead", "employee"] });
});

const va = () => makePerson("sfuva", { managerId: lead.employeeId });

async function ticket(person: Person, opts: { category?: string; route?: string; status?: string; assignee?: string | null } = {}) {
  const text = sealed();
  const status = opts.status ?? "new";
  const done = status === "resolved" || status === "closed";
  await rows(sql`
    insert into ops.support_tickets (id, requester_user_id, employee_id, category, route, status, subject_enc, body_enc, assignee_user_id, first_reply_due_at, resolved_at, closed_at)
    values (${text.id}, ${person.user.id}, ${person.employeeId}, ${opts.category ?? "hours"}, ${opts.route ?? "lead"}, ${status}, ${text.subject}, ${text.body}, ${opts.assignee ?? null},
            now() + interval '1 day', ${done ? sql`now()` : sql`null`}, ${status === "closed" ? sql`now()` : sql`null`})`);
  return text.id;
}

const correction = async (person: Person, at: string, createdAt = new Date().toISOString()) =>
  (await rows<{ id: string }>(sql`
    insert into time.clock_corrections (employee_id, requested_by, reason, proposed, created_at)
    values (${person.employeeId}, ${person.user.id}, 'Forgot to clock out', ${JSON.stringify([{ type: "clock_out", at }])}::jsonb, ${createdAt}::timestamptz) returning id`))[0].id;

describe("linking a time correction", () => {
  it("is for the handler only, and not on a closed ticket", async () => {
    const person = await va();
    const id = await ticket(person);
    const mine = await correction(person, new Date().toISOString());
    as(person.user);
    expect(await actions.linkCorrection({ ticketId: id, correctionId: mine })).toEqual({ ok: false, error: "You do not have access to do that." });

    const closed = await ticket(person, { status: "closed" });
    as(lead.user);
    expect(await actions.linkCorrection({ ticketId: closed, correctionId: mine })).toEqual({ ok: false, error: "This ticket is closed. Open a new one." });
  });

  it("shows the day in the person's own time zone", async () => {
    const person = await va();
    await rows(sql`insert into time.clock_prefs (employee_id, time_zone) values (${person.employeeId}, 'Asia/Manila')`);
    const id = await ticket(person);
    // 6 PM UTC on the 10th is already the 11th in Manila (and still the 10th in Arizona).
    const c = await correction(person, "2026-11-10T18:00:00Z");
    as(lead.user);
    expect((await queries.getTicket(id)).corrections.find((x) => x.id === c)?.day).toBe("2026-11-11");
  });

  it("keeps the linked correction in the list however old it is", async () => {
    const person = await va();
    const id = await ticket(person);
    const old = await correction(person, "2026-01-05T10:00:00Z", "2026-01-05T10:00:00Z");
    for (let i = 0; i < 51; i++) await correction(person, "2026-10-01T10:00:00Z");
    as(lead.user);
    expect((await queries.getTicket(id)).corrections.map((c) => c.id)).not.toContain(old);
    expect((await actions.linkCorrection({ ticketId: id, correctionId: old })).ok).toBe(true);
    const list = (await queries.getTicket(id)).corrections;
    expect(list.map((c) => c.id)).toContain(old);
    expect(list).toHaveLength(51);
  });
});

describe("long lists", () => {
  it("reaches every ticket, with no ceiling", async () => {
    const person = await va();
    const batch = Array.from({ length: 1001 }, () => sealed());
    await rows(sql`
      insert into ops.support_tickets (id, requester_user_id, employee_id, category, route, status, subject_enc, body_enc, first_reply_due_at, resolved_at, closed_at)
      values ${sql.join(batch.map((t) => sql`(${t.id}, ${person.user.id}, ${person.employeeId}, 'other', 'lead', 'closed', ${t.subject}, ${t.body}, now(), now(), now())`), sql`, `)}`);

    as(person.user);
    const mine = await queries.listMyTickets({ page: 11, pageSize: 100 });
    expect(mine.info.total).toBe(1001);
    expect(mine.rows).toHaveLength(1);

    as(lead.user);
    const desk = await queries.listDesk({ view: "open", status: "closed", page: 11, pageSize: 100 });
    expect(desk.info.total).toBeGreaterThanOrEqual(1001);
    expect(desk.rows.length).toBeGreaterThanOrEqual(1);
  });
});

describe("handling a ticket", () => {
  it("says when moving it to another category took it out of the handler's queue", async () => {
    const person = await va();
    const id = await ticket(person);
    const kept = await ticket(person);
    as(hr.user);
    expect(await actions.updateTicket({ ticketId: kept, category: "device" })).toEqual({ ok: true, data: { stillYours: true } });
    as(lead.user);
    expect(await actions.updateTicket({ ticketId: id, priority: "high" })).toEqual({ ok: true, data: { stillYours: true } });
    expect(await actions.updateTicket({ ticketId: id, category: "device" })).toEqual({ ok: true, data: { stillYours: false } });
  });

  it("will not say it waits on the person before anyone has written to them", async () => {
    const person = await va();
    const id = await ticket(person);
    as(lead.user);
    expect(await actions.updateTicket({ ticketId: id, status: "waiting_on_requester" })).toEqual({ ok: false, error: "Send a reply first, so the person knows what you need." });
    expect((await actions.replyToTicket({ ticketId: id, body: "A note first.", internal: true })).ok).toBe(true);
    expect((await actions.updateTicket({ ticketId: id, status: "waiting_on_requester" })).ok).toBe(false);
    expect((await actions.replyToTicket({ ticketId: id, body: "Which day was it?" })).ok).toBe(true);
    expect((await actions.updateTicket({ ticketId: id, status: "waiting_on_requester" })).ok).toBe(true);
  });

  it("tells the people on the route when the person closes a ticket nobody has taken", async () => {
    const person = await va();
    const id = await ticket(person);
    as(person.user);
    expect((await actions.resolveOwnTicket({ ticketId: id })).ok).toBe(true);
    const told = async (userId: string) => (await noticesFor(userId, "support.status")).filter((n) => n.link === `/support-desk/${id}`).length;
    expect(await told(lead.user.id)).toBe(1);
    expect(await told(hr.user.id)).toBe(1);
    expect(await told(person.user.id)).toBe(0);
  });

  it("treats an archived handler as nobody, and follows a changed attendance lead", async () => {
    const attendance = await makePerson("sfuatt", { roles: ["team_lead", "employee"] });
    const gone = await makePerson("sfugone", { agent: true });
    const person = await va();
    const hours = await ticket(person, { assignee: attendance.user.id });
    const device = await ticket(person, { category: "device", route: "desk", assignee: gone.user.id });
    await rows(sql`insert into core.attendance_leads (employee_id, lead_employee_id) values (${person.employeeId}, ${attendance.employeeId})`);
    const unassigned = async (id: string) => {
      as(hr.user);
      return (await queries.listDesk({ view: "unassigned", pageSize: 100 })).rows.some((r) => r.id === id);
    };
    expect(await unassigned(hours)).toBe(false);
    expect(await unassigned(device)).toBe(false);

    await rows(sql`delete from core.attendance_leads where employee_id = ${person.employeeId}`);
    await rows(sql`update core.users set archived_at = now() where id = ${gone.user.id}`);
    expect(await unassigned(hours)).toBe(true);
    expect(await unassigned(device)).toBe(true);
    as(attendance.user);
    await expect(queries.getTicket(hours)).rejects.toMatchObject({ name: "ForbiddenError" });
  });
});

describe("links in old notifications", () => {
  async function carried(person: Person) {
    const old = crypto.randomUUID();
    const id = await ticket(person, { category: "other", route: "desk" });
    await rows(sql`update ops.support_tickets set legacy_type = 'support', legacy_id = ${old} where id = ${id}`);
    return { old, id };
  }

  it("lead to the ticket that was carried over, for those who may see it", async () => {
    const person = await va();
    const { old, id } = await carried(person);
    as(hr.user);
    expect(await queries.oldRequestDestination(old, false)).toBe(`/support/${id}`);
    as(person.user);
    expect(await queries.oldRequestDestination(old, true)).toBe(`/support/${id}`);
    as((await va()).user);
    expect(await queries.oldRequestDestination(old, true)).toBeNull();
  });

  it("send a handler to the desk when the old request was not carried over", async () => {
    as(hr.user);
    expect(await queries.oldRequestDestination(crypto.randomUUID(), false)).toBe("/support-desk");
    expect(await queries.oldRequestDestination("not-an-id", false)).toBe("/support-desk");
    expect(await queries.oldRequestDestination(crypto.randomUUID(), true)).toBeNull();
    as((await va()).user);
    expect(await queries.oldRequestDestination(crypto.randomUUID(), false)).toBeNull();
  });
});

describe("who an old link sends to the desk", () => {
  it("only the roles that have a queue", async () => {
    const goes: Record<string, string | null> = { super_admin: "/support-desk", hr_admin: "/support-desk", team_lead: "/support-desk", recruiter: null, executive: null, employee: null };
    for (const [role, destination] of Object.entries(goes)) {
      as(await makeUser("sfurole", [role as never]));
      expect(await queries.oldRequestDestination(crypto.randomUUID(), false), role).toBe(destination);
    }
  });
});

describe("carried screenshots", () => {
  it("are marked deleted on the old record too", async () => {
    const person = await va();
    const id = await ticket(person, { status: "closed" });
    await rows(sql`update ops.support_tickets set resolved_at = now() - interval '91 days', closed_at = now() - interval '91 days' where id = ${id}`);
    const path = `evidence/${uniq("old")}.png`;
    await fake.write("employee-docs", path, PNG_BYTES);
    await rows(sql`insert into time.correction_evidence (employee_id, uploaded_by, storage_path, mime) values (${person.employeeId}, ${person.user.id}, ${path}, 'image/png')`);
    await rows(sql`insert into ops.support_ticket_files (ticket_id, uploaded_by, bucket, storage_path, mime, created_at) values (${id}, ${person.user.id}, 'employee-docs', ${path}, 'image/png', ${new Date(Date.now() - 100 * DAY).toISOString()}::timestamptz)`);

    await jobs.purgeSupportFiles();

    expect(fake.objects.has(fake.key("employee-docs", path))).toBe(false);
    expect(await rows(sql`select 1 from time.correction_evidence where storage_path = ${path} and purged_at is not null`)).toHaveLength(1);
  });
});

describe("the desk guide", () => {
  it("opens for a support agent who is not a lead or HR", async () => {
    const { getHelpArticle } = await import("@/modules/help/content");
    expect(getHelpArticle(agent.user, "attendance", "work-the-support-desk")).not.toBeNull();
    expect(getHelpArticle({ roles: ["employee"] }, "attendance", "work-the-support-desk")).toBeNull();
  });
});
