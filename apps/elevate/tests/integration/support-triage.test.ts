import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { FakeStorage, PNG_BYTES } from "./fake-storage";
import { makePerson, makeUser, noticesFor, rows, uniq, type Person, type TestUser } from "./support-desk-helpers";

// Replies, internal notes, triage and the queues on a real database: who may do what, and what the requester can never see.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.42" }) }));

const { setDocumentStorage } = await import("@/modules/documents/storage");
const actions = await import("@/modules/support/ticket-actions");
const queries = await import("@/modules/support/ticket-queries");
const { formatInZone } = await import("@/lib/time");

const fake = new FakeStorage();
const NO_ACCESS = "You do not have access to do that.";
const refused = { ok: false, error: NO_ACCESS };
const as = (u: TestUser) => {
  current.user = u;
};
const today = () => formatInZone(new Date(), "America/Phoenix", "yyyy-MM-dd");

let hr: Person;
let agent: Person;
let lead: Person;
let otherLead: Person;
beforeAll(async () => {
  setDocumentStorage(fake);
  hr = await makePerson("sthr", { roles: ["hr_admin", "employee"] });
  agent = await makePerson("stagent", { agent: true });
  lead = await makePerson("stlead", { roles: ["team_lead", "employee"] });
  otherLead = await makePerson("stother", { roles: ["team_lead", "employee"] });
});

const va = () => makePerson("stva", { managerId: lead.employeeId });

async function file(person: Person, category: "hours" | "device" | "other", extra: Record<string, unknown> = {}) {
  as(person.user);
  const upload = await actions.requestTicketUpload({ mime: "image/png", size: PNG_BYTES.length });
  if (!upload.ok) throw new Error(upload.error);
  fake.put("support-files", upload.data.path, PNG_BYTES);
  const result = await actions.createTicket({ category, subject: `Subject ${uniq("s")}`, details: "The full description of the problem.", workDate: today(), fileIds: [upload.data.id], ...extra });
  if (!result.ok) throw new Error(result.error);
  return result.data.id;
}
const ticket = async (id: string) =>
  (await rows<{ status: string; priority: string; route: string; assignee_user_id: string | null; first_replied_at: Date | null; resolved_at: Date | null; due_hours: number; correction_id: string | null }>(sql`
    select status, priority, route, assignee_user_id, first_replied_at, resolved_at, correction_id, extract(epoch from (first_reply_due_at - created_at))::float8 / 3600 as due_hours
    from ops.support_tickets where id = ${id}`))[0];
const onDesk = async (u: TestUser, view: "mine" | "unassigned" | "open", id: string) => {
  as(u);
  const page = await queries.listDesk({ view, pageSize: 100 });
  return page.rows.some((r) => r.id === id);
};

describe("who may work a ticket", () => {
  it("gives a lead their own people's time tickets and nobody else's queue", async () => {
    const person = await va();
    const hours = await file(person, "hours");
    const device = await file(person, "device");

    as(lead.user);
    expect((await queries.getTicket(hours)).standing).toBe("handler");
    expect((await actions.replyToTicket({ ticketId: hours, body: "Looking at it now." })).ok).toBe(true);
    await expect(queries.getTicket(device)).rejects.toMatchObject({ name: "ForbiddenError" });
    expect(await actions.replyToTicket({ ticketId: device, body: "Not mine." })).toEqual(refused);

    as(otherLead.user);
    await expect(queries.getTicket(hours)).rejects.toMatchObject({ name: "ForbiddenError" });
    expect(await actions.replyToTicket({ ticketId: hours, body: "Hello." })).toEqual(refused);
    expect(await actions.updateTicket({ ticketId: hours, status: "resolved" })).toEqual(refused);

    as(agent.user);
    expect((await queries.getTicket(device)).standing).toBe("handler");
    await expect(queries.getTicket(hours)).rejects.toMatchObject({ name: "ForbiddenError" });
    expect(await actions.updateTicket({ ticketId: hours, priority: "low" })).toEqual(refused);
    await expect(queries.getTicket(randomUUID())).rejects.toMatchObject({ name: "ForbiddenError" });
  });

  it("never lets anyone handle their own ticket, even HR", async () => {
    const own = await file(hr, "device");
    as(hr.user);
    expect((await queries.getTicket(own)).standing).toBe("requester");
    expect(await actions.updateTicket({ ticketId: own, status: "resolved" })).toEqual(refused);
    expect(await actions.updateTicket({ ticketId: own, assigneeUserId: hr.user.id })).toEqual(refused);
    expect(await actions.replyToTicket({ ticketId: own, body: "A note to self.", internal: true })).toEqual(refused);
    expect(await onDesk(hr.user, "open", own)).toBe(false);
  });

  // Review Focus 1
  it("takes access away with the lead or the flag, and the ticket shows as unassigned to HR", async () => {
    const person = await va();
    const hours = await file(person, "hours");
    const device = await file(person, "device");
    as(hr.user);
    expect((await actions.updateTicket({ ticketId: hours, assigneeUserId: lead.user.id })).ok).toBe(true);
    expect((await actions.updateTicket({ ticketId: device, assigneeUserId: agent.user.id })).ok).toBe(true);
    expect(await onDesk(hr.user, "unassigned", hours)).toBe(false);

    await rows(sql`update core.employees set manager_id = ${otherLead.employeeId} where id = ${person.employeeId}`);
    await rows(sql`update core.users set is_support_agent = false where id = ${agent.user.id}`);
    as(lead.user);
    await expect(queries.getTicket(hours)).rejects.toMatchObject({ name: "ForbiddenError" });
    as({ ...agent.user, isSupportAgent: false });
    await expect(queries.getTicket(device)).rejects.toMatchObject({ name: "ForbiddenError" });
    expect(await onDesk(hr.user, "unassigned", hours)).toBe(true);
    expect(await onDesk(hr.user, "unassigned", device)).toBe(true);
    await rows(sql`update core.users set is_support_agent = true where id = ${agent.user.id}`);
  });

  it("assigns only to someone who can handle it", async () => {
    const person = await va();
    const hours = await file(person, "hours");
    as(hr.user);
    const cannot = { ok: false, error: "That person cannot handle this ticket." };
    for (const userId of [agent.user.id, otherLead.user.id, person.user.id]) expect(await actions.updateTicket({ ticketId: hours, assigneeUserId: userId })).toEqual(cannot);
    const people = await queries.listAssignable(hours);
    expect(people.map((p) => p.userId)).toEqual(expect.arrayContaining([lead.user.id, hr.user.id]));
    expect(people.map((p) => p.userId)).not.toContain(agent.user.id);
  });
});

describe("internal notes", () => {
  // Review Focus 2
  it("never reach the requester in any way", async () => {
    const person = await va();
    const id = await file(person, "device");
    const secret = uniq("NOTE");
    as(agent.user);
    expect((await actions.replyToTicket({ ticketId: id, body: `Internal ${secret}`, internal: true })).ok).toBe(true);
    expect((await ticket(id)).first_replied_at).toBeNull();
    expect((await ticket(id)).status).toBe("new");
    expect((await queries.getTicket(id)).messages.map((m) => m.kind)).toEqual(["internal_note"]);

    as(person.user);
    const mine = await queries.getTicket(id);
    expect(mine.messages).toEqual([]);
    expect(JSON.stringify(mine)).not.toContain(secret);
    expect(JSON.stringify(await queries.listMyTickets({}))).not.toContain(secret);
    expect(await noticesFor(person.user.id, "support.reply")).toEqual([]);
    expect(await actions.replyToTicket({ ticketId: id, body: "Trying a note", internal: true })).toEqual(refused);
    expect(JSON.stringify(await rows(sql`select title, body from ops.notifications`))).not.toContain(secret);
    expect(JSON.stringify(await rows(sql`select metadata, before, after from ops.audit_log where target_type = 'support_ticket'`))).not.toContain(secret);
  });
});

describe("the conversation and statuses", () => {
  it("marks the first public reply, tells the other side, and reopens on the requester's answer", async () => {
    const person = await va();
    const id = await file(person, "device");
    as(agent.user);
    expect((await actions.replyToTicket({ ticketId: id, body: "Please restart it." })).ok).toBe(true);
    let t = await ticket(id);
    expect(t.status).toBe("open");
    expect(t.first_replied_at).not.toBeNull();
    expect((await noticesFor(person.user.id, "support.reply")).map((n) => n.link)).toEqual([`/support/${id}`]);

    expect((await actions.updateTicket({ ticketId: id, status: "waiting_on_requester" })).ok).toBe(true);
    as(person.user);
    expect((await actions.replyToTicket({ ticketId: id, body: "Done, still silent." })).ok).toBe(true);
    expect((await ticket(id)).status).toBe("open");

    as(agent.user);
    expect((await actions.updateTicket({ ticketId: id, status: "resolved" })).ok).toBe(true);
    expect((await ticket(id)).resolved_at).not.toBeNull();
    as(person.user);
    expect((await actions.replyToTicket({ ticketId: id, body: "It broke again." })).ok).toBe(true);
    t = await ticket(id);
    expect(t.status).toBe("open");
    expect(t.resolved_at).toBeNull();

    const thread = await queries.getTicket(id);
    expect(thread.messages.map((m) => [m.fromRequester, m.body])).toEqual([[false, "Please restart it."], [true, "Done, still silent."], [true, "It broke again."]]);
    expect(thread.events.every((e) => e.kind === "created" || e.kind === "status")).toBe(true);
    expect(thread.events.map((e) => e.to)).toContain("resolved");
  });

  it("lets the requester close it themselves, and refuses replies once closed", async () => {
    const person = await va();
    const id = await file(person, "device");
    as(person.user);
    expect((await actions.resolveOwnTicket({ ticketId: id })).ok).toBe(true);
    expect((await ticket(id)).status).toBe("resolved");
    expect((await actions.resolveOwnTicket({ ticketId: id })).ok).toBe(false);
    as(agent.user);
    expect(await actions.resolveOwnTicket({ ticketId: id })).toEqual(refused);
    await rows(sql`update ops.support_tickets set status = 'closed', closed_at = now() where id = ${id}`);
    const closed = { ok: false, error: "This ticket is closed. Open a new one." };
    as(person.user);
    expect(await actions.replyToTicket({ ticketId: id, body: "One more thing." })).toEqual(closed);
    as(agent.user);
    expect(await actions.replyToTicket({ ticketId: id, body: "One more thing." })).toEqual(closed);
    expect(await actions.updateTicket({ ticketId: id, status: "open" })).toEqual(closed);
  });

  it("recounts the reply target on priority, and re-routes on category", async () => {
    const person = await va();
    const id = await file(person, "device");
    as(hr.user);
    expect((await actions.updateTicket({ ticketId: id, priority: "urgent" })).ok).toBe(true);
    expect((await ticket(id)).due_hours).toBe(1);
    expect((await actions.updateTicket({ ticketId: id, assigneeUserId: agent.user.id })).ok).toBe(true);
    expect((await actions.updateTicket({ ticketId: id, category: "hours" })).ok).toBe(true);
    expect(await ticket(id)).toMatchObject({ route: "lead", assignee_user_id: null });
    const events = await rows<{ kind: string }>(sql`select kind from ops.support_ticket_events where ticket_id = ${id} order by created_at, kind`);
    expect(events.map((e) => e.kind)).toEqual(expect.arrayContaining(["priority", "category", "assignee"]));
    as(lead.user);
    expect((await queries.getTicket(id)).standing).toBe("handler");
  });

  it("links only the same person's correction", async () => {
    const person = await va();
    const other = await va();
    const id = await file(person, "hours");
    const correction = async (employeeId: string, userId: string) =>
      (await rows<{ id: string }>(sql`insert into time.clock_corrections (employee_id, requested_by, reason, proposed) values (${employeeId}, ${userId}, 'Forgot to clock out', ${JSON.stringify([{ type: "clock_out", at: new Date().toISOString() }])}::jsonb) returning id`))[0].id;
    const theirs = await correction(other.employeeId, other.user.id);
    const mine = await correction(person.employeeId, person.user.id);
    as(lead.user);
    expect(await actions.linkCorrection({ ticketId: id, correctionId: theirs })).toEqual({ ok: false, error: "That correction is not for this person." });
    expect((await actions.linkCorrection({ ticketId: id, correctionId: mine })).ok).toBe(true);
    expect((await ticket(id)).correction_id).toBe(mine);
    expect((await queries.getTicket(id)).corrections.map((c) => c.id)).toContain(mine);
    expect((await actions.linkCorrection({ ticketId: id, correctionId: null })).ok).toBe(true);
    expect((await ticket(id)).correction_id).toBeNull();
  });

  it("opens a screenshot only for the people on the ticket, and logs it", async () => {
    const person = await va();
    const id = await file(person, "device");
    as(person.user);
    const [shotRow] = (await queries.getTicket(id)).files;
    const opened = await actions.openTicketFile({ fileId: shotRow.id });
    expect(opened.ok && opened.data.url).toContain("expires=60");
    as(otherLead.user);
    expect(await actions.openTicketFile({ fileId: shotRow.id })).toEqual(refused);
    expect(await rows(sql`select 1 from ops.audit_log where action = 'support.file_open' and target_id = ${id}`)).toHaveLength(1);
  });
});

describe("the queues", () => {
  it("orders overdue first, filters, counts, and refuses people with no queue", async () => {
    const person = await va();
    const late = await file(person, "device");
    const soon = await file(person, "device");
    await rows(sql`update ops.support_tickets set first_reply_due_at = now() - interval '2 hours' where id = ${late}`);
    as(agent.user);
    const page = await queries.listDesk({ view: "open", category: "device", pageSize: 100 });
    const ids = page.rows.map((r) => r.id);
    expect(ids.indexOf(late)).toBeLessThan(ids.indexOf(soon));
    expect(page.rows.find((r) => r.id === late)).toMatchObject({ overdue: true, requesterName: expect.stringContaining("stva") });
    expect(page.rows.every((r) => r.category === "device" && r.route === "desk")).toBe(true);
    const counts = await queries.countDesk();
    expect(counts.waiting).toBeGreaterThanOrEqual(2);
    expect(counts.overdue).toBeGreaterThanOrEqual(1);

    as(await makeUser("stnobody", ["employee"]));
    await expect(queries.listDesk({ view: "open" })).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(queries.countDesk()).rejects.toMatchObject({ name: "ForbiddenError" });
  });
});
