import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { boardName, columnsOf, staff, va, type Person, type TestUser } from "./projects-helpers";
import { makePerson, rows, sealed, uniq } from "./support-desk-helpers";

// A support ticket turned into a task: who may do it, what the card holds, and what the person who sent the ticket can learn (nothing).

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.42" }) }));

const boards = await import("@/modules/projects/board-actions");
const cards = await import("@/modules/projects/card-actions");
const cardQueries = await import("@/modules/projects/card-queries");
const link = await import("@/modules/projects/ticket-link-actions");
const { taskForTicket, taskTargets } = await import("@/modules/projects/ticket-link");
const tickets = await import("@/modules/support/ticket-actions");
const ticketQueries = await import("@/modules/support/ticket-queries");

const refused = { ok: false, error: "You do not have access to do that." };
const forbidden = { name: "ForbiddenError" };
const as = (u: TestUser) => {
  current.user = u;
};
const must = <T>(result: { ok: true; data: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error);
  return result.data;
};

let hr: Person;
let secondHr: Person;
let lead: Person;
let agent: Person;
beforeAll(async () => {
  hr = await staff("plhr", "hr_admin");
  secondHr = await staff("plhr2", "hr_admin");
  lead = await staff("pllead");
  agent = await makePerson("plagent", { agent: true });
});

/** A desk ticket (device) from a new contractor, handled by HR and support agents. */
async function ticket() {
  const requester = await va("plva");
  const t = sealed();
  await rows(sql`insert into ops.support_tickets (id, requester_user_id, employee_id, category, route, subject_enc, body_enc, first_reply_due_at)
    values (${t.id}, ${requester.user.id}, ${requester.employeeId}, 'device', 'desk', ${t.subject}, ${t.body}, now() + interval '1 day')`);
  const [{ number }] = await rows<{ number: number }>(sql`select number from ops.support_tickets where id = ${t.id}`);
  return { id: t.id, requester, ref: `HD-${String(number).padStart(4, "0")}` };
}

async function board(owner: Person = hr) {
  as(owner.user);
  const name = boardName();
  const { id } = must(await boards.createBoard({ name, description: "" }));
  const [todo, doing, done] = await columnsOf(id);
  return { id, name, todo: todo.id, doing: doing.id, done: done.id };
}
const statusOf = async (id: string) => (await rows<{ status: string }>(sql`select status from ops.support_tickets where id = ${id}`))[0].status;

describe("making a task from a ticket", () => {
  it("needs both handling the ticket and editing the board", async () => {
    const t = await ticket();
    const b = await board();
    const input = { ticketId: t.id, boardId: b.id, columnId: b.todo, title: `Follow up ${t.ref}` };
    // On the board but not a handler of this ticket
    must(await boards.setMember({ boardId: b.id, userId: lead.user.id, role: "editor" }));
    as(lead.user);
    expect(await link.createCardFromTicket(input)).toEqual(refused);
    // A handler who is not on the board, then one who may only read it
    as(secondHr.user);
    expect(await link.createCardFromTicket(input)).toEqual(refused);
    as(hr.user);
    must(await boards.setMember({ boardId: b.id, userId: secondHr.user.id, role: "viewer" }));
    as(secondHr.user);
    expect(await link.createCardFromTicket(input)).toEqual(refused);
    // A support agent with no internal role has no boards at all
    as(agent.user);
    expect(await link.createCardFromTicket(input)).toEqual(refused);
    // The person who sent it
    as(t.requester.user);
    expect(await link.createCardFromTicket(input)).toEqual(refused);

    as(hr.user);
    expect((await link.createCardFromTicket(input)).ok).toBe(true);
  });

  it("copies no ticket text, and makes one task per ticket", async () => {
    const t = await ticket();
    const b = await board();
    const input = { ticketId: t.id, boardId: b.id, columnId: b.todo, title: `Follow up ${t.ref}` };
    const { cardId } = must(await link.createCardFromTicket(input));
    const [card] = await rows<{ title: string; description_enc: string | null; ticket_id: string }>(sql`select title, description_enc, ticket_id from ops.cards where id = ${cardId}`);
    expect(card).toEqual({ title: `Follow up ${t.ref}`, description_enc: null, ticket_id: t.id });
    const detail = await cardQueries.getCard(cardId);
    expect(detail).toMatchObject({ ticketRef: t.ref, items: [], comments: [] });
    expect(JSON.stringify(detail)).not.toMatch(/A subject|description of the problem/);
    expect(await link.createCardFromTicket(input)).toEqual({ ok: false, error: "This ticket already has a task." });
    const other = await board();
    expect(await link.createCardFromTicket({ ...input, boardId: other.id, columnId: other.todo })).toEqual({ ok: false, error: "This ticket already has a task." });
    must(await cards.archiveCard({ cardId }));
    expect((await link.createCardFromTicket({ ...input, boardId: other.id, columnId: other.todo })).ok).toBe(true);
    expect(await cards.restoreCard({ cardId })).toEqual({ ok: false, error: "The ticket has another task now." });
  });

  // Review Focus 4
  it("tells the person who sent the ticket nothing about the task", async () => {
    const t = await ticket();
    const b = await board();
    as(t.requester.user);
    const before = JSON.stringify(await ticketQueries.getTicket(t.id));
    const noticeCount = async () => (await rows<{ n: number }>(sql`select count(*)::int as n from ops.notifications where user_id = ${t.requester.user.id}`))[0].n;

    as(hr.user);
    const { cardId } = must(await link.createCardFromTicket({ ticketId: t.id, boardId: b.id, columnId: b.todo, title: "Order a replacement headset" }));
    expect(await cards.setAssignees({ cardId, userIds: [t.requester.user.id] })).toEqual({ ok: false, error: "The person who sent the ticket cannot be assigned to its task." });
    const detail = await cardQueries.getCard(cardId);
    expect("assignable" in detail && detail.assignable.some((p) => p.userId === t.requester.user.id)).toBe(false);
    must(await cards.moveCard({ cardId, columnId: b.done, beforeCardId: null }));

    as(t.requester.user);
    expect(JSON.stringify(await ticketQueries.getTicket(t.id))).toBe(before);
    await expect(taskForTicket(t.id)).rejects.toMatchObject(forbidden);
    await expect(cardQueries.getCard(cardId)).rejects.toMatchObject(forbidden);
    expect(await cardQueries.listMyTasks()).toEqual([]);
    expect(await noticeCount()).toBe(0);
  });

  // A staff member can send a ticket too, and the task about it must stay out of their reach even though they may run boards.
  it("keeps a staff member's own ticket task off their boards, and keeps them off the board that has it", async () => {
    const sender = await staff("plsender");
    const t = sealed();
    await rows(sql`insert into ops.support_tickets (id, requester_user_id, employee_id, category, route, subject_enc, body_enc, first_reply_due_at)
      values (${t.id}, ${sender.user.id}, ${sender.employeeId}, 'device', 'desk', ${t.subject}, ${t.body}, now() + interval '1 day')`);

    const shared = await board();
    must(await boards.setMember({ boardId: shared.id, userId: sender.user.id, role: "viewer" }));
    const input = (b: { id: string; todo: string }) => ({ ticketId: t.id, boardId: b.id, columnId: b.todo, title: `Task ${uniq("t")}` });
    expect(await link.createCardFromTicket(input(shared))).toEqual({ ok: false, error: "The person who sent the ticket is on that board. Choose another board." });

    const apart = await board();
    const { cardId } = must(await link.createCardFromTicket(input(apart)));
    const keptOut = { ok: false, error: "That person cannot be added to this board." };
    expect(await boards.setMember({ boardId: apart.id, userId: sender.user.id, role: "viewer" })).toEqual(keptOut);
    expect(await boards.transferOwnership({ boardId: apart.id, userId: sender.user.id })).toEqual(keptOut);
    // Archiving the task does not open the door: an archived task can still be read by members.
    must(await cards.archiveCard({ cardId }));
    expect(await boards.setMember({ boardId: apart.id, userId: sender.user.id, role: "editor" })).toEqual(keptOut);

    // HR who sent a ticket cannot join their way to its task either.
    const mine = sealed();
    await rows(sql`insert into ops.support_tickets (id, requester_user_id, employee_id, category, route, subject_enc, body_enc, first_reply_due_at)
      values (${mine.id}, ${secondHr.user.id}, ${secondHr.employeeId}, 'device', 'desk', ${mine.subject}, ${mine.body}, now() + interval '1 day')`);
    as(hr.user);
    must(await link.createCardFromTicket({ ...input(apart), ticketId: mine.id }));
    as(secondHr.user);
    expect(await boards.joinBoard({ boardId: apart.id })).toEqual(keptOut);
    expect(await boards.transferOwnership({ boardId: apart.id, userId: secondHr.user.id })).toEqual(keptOut);
  });

  it("offers a handler only the boards they can add to", async () => {
    const mine = await board(secondHr);
    const theirs = await board(hr);
    as(secondHr.user);
    const targets = await taskTargets();
    expect(targets.find((x) => x.id === mine.id)).toMatchObject({ name: mine.name, columns: [{ id: mine.todo }, { id: mine.doing }, { id: mine.done }] });
    expect(targets.some((x) => x.id === theirs.id)).toBe(false);
    as(agent.user);
    expect(await taskTargets()).toEqual([]);
  });
});

describe("the task on the ticket page", () => {
  it("shows the board to its members and only that there is a task to other handlers", async () => {
    const t = await ticket();
    const b = await board();
    as(hr.user);
    expect(await taskForTicket(t.id)).toBeNull();
    const { cardId } = must(await link.createCardFromTicket({ ticketId: t.id, boardId: b.id, columnId: b.todo, title: `Task ${uniq("t")}` }));
    expect(await taskForTicket(t.id)).toEqual({ cardId, boardId: b.id, boardName: b.name, done: false });
    for (const handler of [secondHr, agent]) {
      as(handler.user);
      expect(await taskForTicket(t.id)).toEqual({ hidden: true });
    }
    as(lead.user);
    await expect(taskForTicket(t.id)).rejects.toMatchObject(forbidden);
  });

  it("offers to resolve the ticket only to someone who may, and only while it is open", async () => {
    const t = await ticket();
    const b = await board();
    must(await boards.setMember({ boardId: b.id, userId: lead.user.id, role: "editor" }));
    const { cardId } = must(await link.createCardFromTicket({ ticketId: t.id, boardId: b.id, columnId: b.todo, title: `Task ${uniq("t")}` }));
    const move = (columnId: string) => cards.moveCard({ cardId, columnId, beforeCardId: null }).then(must);

    expect(await move(b.doing)).toEqual({ resolveTicketId: null });
    as(lead.user);
    expect(await move(b.done)).toEqual({ resolveTicketId: null });
    as(hr.user);
    // Already done: moving within done asks nothing
    expect(await move(b.done)).toEqual({ resolveTicketId: null });
    await move(b.todo);
    expect(await move(b.done)).toEqual({ resolveTicketId: t.id });

    must(await tickets.updateTicket({ ticketId: t.id, status: "resolved" }));
    expect(await statusOf(t.id)).toBe("resolved");
    await move(b.todo);
    expect(await move(b.done)).toEqual({ resolveTicketId: null });
  });
});
