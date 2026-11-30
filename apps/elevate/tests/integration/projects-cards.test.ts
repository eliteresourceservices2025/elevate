import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { boardName, columnsOf, staff, va, type Person, type TestUser } from "./projects-helpers";
import { rows } from "./support-desk-helpers";

// Cards on a real database: encryption, order, done, who can be assigned, and what a contractor/VA assigned to a card can and cannot do.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.42" }) }));

const boards = await import("@/modules/projects/board-actions");
const boardQueries = await import("@/modules/projects/board-queries");
const actions = await import("@/modules/projects/card-actions");
const queries = await import("@/modules/projects/card-queries");

const NO_ACCESS = "You do not have access to do that.";
const refused = { ok: false, error: NO_ACCESS };
const forbidden = { name: "ForbiddenError" };
const as = (u: TestUser) => {
  current.user = u;
};
const must = <T>(result: { ok: true; data: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error);
  return result.data;
};

let owner: Person;
let editor: Person;
let viewer: Person;
let outsider: Person;
beforeAll(async () => {
  owner = await staff("pcowner");
  editor = await staff("pceditor", "recruiter");
  viewer = await staff("pcviewer", "executive");
  outsider = await staff("pcout", "hr_admin");
});

async function board() {
  as(owner.user);
  const { id } = must(await boards.createBoard({ name: boardName(), description: "A secret board description." }));
  must(await boards.setMember({ boardId: id, userId: editor.user.id, role: "editor" }));
  must(await boards.setMember({ boardId: id, userId: viewer.user.id, role: "viewer" }));
  const [todo, doing, done] = await columnsOf(id);
  return { id, todo: todo.id, doing: doing.id, done: done.id };
}
const card = async (boardId: string, columnId: string, title = "A card") => must(await actions.createCard({ boardId, columnId, title })).id;
const record = async (id: string) =>
  (await rows<{ column_id: string; rank: string; completed_at: Date | null; description_enc: string | null; title: string }>(sql`select column_id, rank, completed_at, description_enc, title from ops.cards where id = ${id}`))[0];
const orderIn = async (columnId: string) => (await rows<{ id: string }>(sql`select id from ops.cards where column_id = ${columnId} and archived_at is null order by rank, id`)).map((r) => r.id);
const events = (cardId: string) => rows<{ kind: string; from_value: string | null; to_value: string | null }>(sql`select kind, from_value, to_value from ops.card_events where card_id = ${cardId} order by created_at, id`);
const version = async (boardId: string) => (await rows<{ version: number }>(sql`select version from ops.boards where id = ${boardId}`))[0].version;

describe("creating and editing cards", () => {
  it("encrypts the description and checklist text, and keeps the audit free of text", async () => {
    const b = await board();
    const id = await card(b.id, b.todo, "Prepare the welcome pack");
    must(await actions.updateCard({ cardId: id, description: "Salary letters and the laptop." }));
    must(await actions.addItem({ cardId: id, text: "Order the laptop" }));
    const [item] = await rows<{ text_enc: string }>(sql`select text_enc from ops.card_checklist_items where card_id = ${id}`);
    expect((await record(id)).description_enc).not.toContain("laptop");
    expect(item.text_enc).not.toContain("laptop");
    const seen = await queries.getCard(id);
    expect(seen).toMatchObject({ title: "Prepare the welcome pack", description: "Salary letters and the laptop.", items: [{ text: "Order the laptop", done: false }] });
    const audit = JSON.stringify(await rows(sql`select action, metadata, before, after from ops.audit_log where target_id = ${id}`));
    expect(audit).toContain("projects.card_view");
    for (const text of ["laptop", "welcome", "Salary"]) expect(audit).not.toContain(text);
  });

  it("changes priority, dates and labels, with history that holds no text", async () => {
    const b = await board();
    const label = must(await boards.addLabel({ boardId: b.id, name: "Hiring", tone: "info" }));
    const id = await card(b.id, b.todo);
    const before = await version(b.id);
    must(await actions.updateCard({ cardId: id, title: "A new private title", priority: "urgent", startDate: "2026-12-01", dueDate: "2026-12-09", labelIds: [label.id] }));
    expect(await version(b.id)).toBe(before + 1);
    const seen = await queries.getCard(id);
    expect(seen).toMatchObject({ priority: "urgent", startDate: "2026-12-01", dueDate: "2026-12-09", labelIds: [label.id] });
    const history = await events(id);
    expect(history.map((e) => e.kind).sort()).toEqual(["created", "due_date", "labels", "priority", "start_date", "title"]);
    expect(history.find((e) => e.kind === "priority")).toMatchObject({ from_value: "normal", to_value: "urgent" });
    expect(JSON.stringify(history)).not.toContain("private");
    expect("activity" in seen && seen.activity.length).toBe(6);
  });

  it("takes only this board's columns and labels", async () => {
    const a = await board();
    const b = await board();
    const foreign = must(await boards.addLabel({ boardId: b.id, name: "Other", tone: "neutral" }));
    const id = await card(a.id, a.todo);
    expect(await actions.createCard({ boardId: a.id, columnId: b.todo, title: "Wrong place" })).toEqual({ ok: false, error: "That column is not on this board." });
    expect(await actions.moveCard({ cardId: id, columnId: b.todo, beforeCardId: null })).toEqual({ ok: false, error: "That column is not on this board." });
    expect(await actions.updateCard({ cardId: id, labelIds: [foreign.id] })).toEqual({ ok: false, error: "That label is not on this board." });
  });

  it("keeps viewers to reading and strangers out", async () => {
    const b = await board();
    const id = await card(b.id, b.todo);
    const item = must(await actions.addItem({ cardId: id, text: "One" }));
    for (const person of [viewer, outsider]) {
      as(person.user);
      for (const result of [
        await actions.createCard({ boardId: b.id, columnId: b.todo, title: "Not allowed" }),
        await actions.updateCard({ cardId: id, priority: "low" }),
        await actions.moveCard({ cardId: id, columnId: b.done, beforeCardId: null }),
        await actions.setAssignees({ cardId: id, userIds: [] }),
        await actions.addItem({ cardId: id, text: "Two" }),
        await actions.tickItem({ itemId: item.id, done: true }),
        await actions.removeItem({ itemId: item.id }),
        await actions.archiveCard({ cardId: id }),
      ]) expect(result).toEqual(refused);
    }
    as(viewer.user);
    expect((await queries.getCard(id)).title).toBe("A card");
    expect((await queries.getBoard(b.id)).role).toBe("viewer");
    as(outsider.user);
    await expect(queries.getCard(id)).rejects.toMatchObject(forbidden);
    await expect(queries.getBoard(b.id)).rejects.toMatchObject(forbidden);
    await expect(queries.getCard(randomUUID())).rejects.toMatchObject(forbidden);
  });

  it("keeps 50 checklist items at most and hides removed ones", async () => {
    const b = await board();
    const id = await card(b.id, b.todo);
    const first = must(await actions.addItem({ cardId: id, text: "Item 1" }));
    for (let i = 2; i <= 50; i++) must(await actions.addItem({ cardId: id, text: `Item ${i}` }));
    expect(await actions.addItem({ cardId: id, text: "Item 51" })).toEqual({ ok: false, error: "A checklist has 50 items at most." });
    must(await actions.removeItem({ itemId: first.id }));
    const seen = await queries.getCard(id);
    expect(seen.items).toHaveLength(49);
    expect(seen.items[0].text).toBe("Item 2");
    expect(await actions.tickItem({ itemId: first.id, done: true })).toEqual({ ok: false, error: "That item was removed." });
  });
});

describe("a start date is never after the due date", () => {
  const dates = async (id: string) => (await rows<{ start_date: string | null; due_date: string | null }>(sql`select start_date::text, due_date::text from ops.cards where id = ${id}`))[0];

  it("moves the other date when one passes it, and records both", async () => {
    const b = await board();
    const id = await card(b.id, b.todo);
    must(await actions.updateCard({ cardId: id, startDate: "2026-12-10", dueDate: "2026-12-12" }));
    must(await actions.updateCard({ cardId: id, dueDate: "2026-12-05" }));
    expect(await dates(id)).toEqual({ start_date: "2026-12-05", due_date: "2026-12-05" });
    expect((await events(id)).slice(-2).map((e) => [e.kind, e.to_value]).sort()).toEqual([["due_date", "2026-12-05"], ["start_date", "2026-12-05"]]);
    must(await actions.updateCard({ cardId: id, startDate: "2026-12-20" }));
    expect(await dates(id)).toEqual({ start_date: "2026-12-20", due_date: "2026-12-20" });
    must(await actions.updateCard({ cardId: id, dueDate: null }));
    expect(await dates(id)).toEqual({ start_date: "2026-12-20", due_date: null });
  });

  it("refuses both the wrong way round and changes nothing", async () => {
    const b = await board();
    const id = await card(b.id, b.todo);
    const before = await version(b.id);
    expect(await actions.updateCard({ cardId: id, priority: "urgent", startDate: "2026-12-09", dueDate: "2026-12-01" })).toEqual({ ok: false, error: "The start date is after the due date." });
    expect(await dates(id)).toEqual({ start_date: null, due_date: null });
    expect(await version(b.id)).toBe(before);
  });

  it("leaves a pair saved the wrong way round alone when something else changes", async () => {
    const b = await board();
    const id = await card(b.id, b.todo);
    await rows(sql`update ops.cards set start_date = '2026-12-09', due_date = '2026-12-01' where id = ${id}`);
    must(await actions.updateCard({ cardId: id, title: "Renamed card" }));
    expect(await dates(id)).toEqual({ start_date: "2026-12-09", due_date: "2026-12-01" });
  });
});

describe("moving", () => {
  it("orders cards and marks them done by column", async () => {
    const b = await board();
    const one = await card(b.id, b.todo, "One");
    const two = await card(b.id, b.todo, "Two");
    const three = await card(b.id, b.todo, "Three");
    expect(await orderIn(b.todo)).toEqual([one, two, three]);
    expect(must(await actions.moveCard({ cardId: three, columnId: b.todo, beforeCardId: one }))).toEqual({ resolveTicketId: null });
    expect(await orderIn(b.todo)).toEqual([three, one, two]);

    must(await actions.moveCard({ cardId: one, columnId: b.done, beforeCardId: null }));
    expect((await record(one)).completed_at).not.toBeNull();
    must(await actions.moveCard({ cardId: one, columnId: b.doing, beforeCardId: null }));
    expect((await record(one)).completed_at).toBeNull();
    expect((await events(one)).filter((e) => e.kind === "column").map((e) => [e.from_value, e.to_value])).toEqual([[b.todo, b.done], [b.done, b.doing]]);

    must(await boards.setColumnDone({ columnId: b.doing, isDone: true }));
    expect((await record(one)).completed_at).not.toBeNull();
    must(await boards.setColumnDone({ columnId: b.doing, isDone: false }));
    expect((await record(one)).completed_at).toBeNull();
    expect((await events(one)).map((e) => e.kind)).toContain("completed");
    expect((await events(one)).map((e) => e.kind)).toContain("reopened");
  });

  // Review Focus 1
  it("still moves a card between two that share a rank, and renumbers the column", async () => {
    const b = await board();
    const one = await card(b.id, b.todo, "One");
    const two = await card(b.id, b.todo, "Two");
    const three = await card(b.id, b.todo, "Three");
    await rows(sql`update ops.cards set rank = 'm' where id in (${one}, ${two})`);
    const [first, second] = await orderIn(b.todo).then((ids) => ids.filter((id) => id !== three));
    must(await actions.moveCard({ cardId: three, columnId: b.todo, beforeCardId: second }));
    expect(await orderIn(b.todo)).toEqual([first, three, second]);
    const ranks = await rows<{ rank: string }>(sql`select rank from ops.cards where column_id = ${b.todo} order by rank`);
    expect(new Set(ranks.map((r) => r.rank)).size).toBe(3);
  });

  it("asks to try again when the card it was dropped before has left the column", async () => {
    const b = await board();
    const one = await card(b.id, b.todo);
    const two = await card(b.id, b.doing);
    expect(await actions.moveCard({ cardId: one, columnId: b.todo, beforeCardId: two })).toEqual({ ok: false, error: "The board changed. Try again." });
  });

  // Review Focus 5
  it("refuses every write on an archived board or card", async () => {
    const b = await board();
    const id = await card(b.id, b.todo);
    const item = must(await actions.addItem({ cardId: id, text: "One" }));
    const writes = [
      () => actions.moveCard({ cardId: id, columnId: b.done, beforeCardId: null }),
      () => actions.updateCard({ cardId: id, priority: "low" }),
      () => actions.setAssignees({ cardId: id, userIds: [owner.user.id] }),
      () => actions.addItem({ cardId: id, text: "Two" }),
      () => actions.tickItem({ itemId: item.id, done: true }),
      () => actions.removeItem({ itemId: item.id }),
    ];

    must(await actions.archiveCard({ cardId: id }));
    for (const write of writes) expect(await write()).toEqual({ ok: false, error: "This task is archived." });
    must(await actions.restoreCard({ cardId: id }));

    must(await boards.archiveBoard({ boardId: b.id }));
    for (const write of [...writes, () => actions.createCard({ boardId: b.id, columnId: b.todo, title: "Late" }), () => actions.archiveCard({ cardId: id }), () => actions.restoreCard({ cardId: id })])
      expect(await write()).toEqual({ ok: false, error: "This board is archived." });
    expect((await record(id)).column_id).toBe(b.todo);
  });

  it("brings a restored card back to a column that still exists", async () => {
    const b = await board();
    const id = await card(b.id, b.doing);
    must(await actions.archiveCard({ cardId: id }));
    must(await boards.archiveColumn({ columnId: b.doing }));
    must(await actions.restoreCard({ cardId: id }));
    expect((await record(id)).column_id).toBe(b.todo);
  });
});

describe("assigning", () => {
  it("takes members and contractors, never staff who are not on the board", async () => {
    const b = await board();
    const id = await card(b.id, b.todo);
    const person = await va();
    expect(await actions.setAssignees({ cardId: id, userIds: [outsider.user.id] })).toEqual({ ok: false, error: "Add them to the board first." });
    expect(await actions.setAssignees({ cardId: id, userIds: [randomUUID()] })).toEqual({ ok: false, error: "That person cannot be assigned." });
    const gone = await va();
    await rows(sql`update core.users set archived_at = now() where id = ${gone.user.id}`);
    expect(await actions.setAssignees({ cardId: id, userIds: [gone.user.id] })).toEqual({ ok: false, error: "That person cannot be assigned." });
    must(await actions.setAssignees({ cardId: id, userIds: [editor.user.id, viewer.user.id, person.user.id] }));
    const seen = await queries.getCard(id);
    expect("assignees" in seen && seen.assignees.map((a) => [a.userId, a.member]).sort()).toEqual([[editor.user.id, true], [viewer.user.id, true], [person.user.id, false]].sort());
    expect("hasVa" in seen && seen.hasVa).toBe(true);
    expect("assignable" in seen && seen.assignable.some((p) => p.userId === outsider.user.id)).toBe(false);
  });

  it("takes a removed member off the board's cards", async () => {
    const b = await board();
    const id = await card(b.id, b.todo);
    must(await actions.setAssignees({ cardId: id, userIds: [editor.user.id] }));
    must(await boards.removeMember({ boardId: b.id, userId: editor.user.id }));
    as(editor.user);
    await expect(queries.getCard(id)).rejects.toMatchObject(forbidden);
    expect((await queries.listMyTasks()).flatMap((g) => g.tasks).some((t) => t.id === id)).toBe(false);
  });

  it("does not fall back to the card-only view for a member who lost every staff role", async () => {
    const demoted = await staff("pcdemoted");
    const b = await board();
    must(await boards.setMember({ boardId: b.id, userId: demoted.user.id, role: "editor" }));
    const id = await card(b.id, b.todo);
    must(await actions.setAssignees({ cardId: id, userIds: [demoted.user.id] }));
    await rows(sql`delete from core.user_roles where user_id = ${demoted.user.id} and role_slug <> 'employee'`);
    as({ ...demoted.user, roles: ["employee"] });
    await expect(queries.getCard(id)).rejects.toMatchObject(forbidden);
    expect((await queries.listMyTasks()).flatMap((g) => g.tasks).some((t) => t.id === id)).toBe(false);
  });
});

// Review Focus 3
describe("a contractor assigned to a card", () => {
  it("sees the card only, ticks items, changes nothing else, and loses it when unassigned", async () => {
    const person = await va();
    const b = await board();
    const label = must(await boards.addLabel({ boardId: b.id, name: "Internal", tone: "info" }));
    const id = await card(b.id, b.todo, "Send your documents");
    const other = await card(b.id, b.todo, "Staff only card");
    must(await actions.updateCard({ cardId: id, description: "Internal staff notes.", dueDate: "2000-01-01", labelIds: [label.id] }));
    const item = must(await actions.addItem({ cardId: id, text: "Upload your ID" }));
    must(await actions.setAssignees({ cardId: id, userIds: [person.user.id] }));

    as(person.user);
    const seen = await queries.getCard(id);
    expect(Object.keys(seen).sort()).toEqual(["comments", "completed", "dueDate", "id", "items", "priority", "startDate", "title"]);
    expect(JSON.stringify(seen)).not.toMatch(/Internal|Board /);
    const mine = await queries.listMyTasks();
    expect(mine).toEqual([{ group: "overdue", tasks: [{ id, title: "Send your documents", dueDate: "2000-01-01", priority: "normal", boardName: null, ticketRef: null }] }]);
    await expect(queries.getBoard(b.id)).rejects.toMatchObject(forbidden);
    await expect(boardQueries.getBoardSettings(b.id)).rejects.toMatchObject(forbidden);
    await expect(queries.getCard(other)).rejects.toMatchObject(forbidden);

    expect((await actions.tickItem({ itemId: item.id, done: true })).ok).toBe(true);
    expect((await queries.getCard(id)).items).toEqual([{ id: item.id, text: "Upload your ID", done: true }]);
    for (const result of [
      await actions.updateCard({ cardId: id, title: "Mine now" }),
      await actions.moveCard({ cardId: id, columnId: b.done, beforeCardId: null }),
      await actions.addItem({ cardId: id, text: "Another" }),
      await actions.removeItem({ itemId: item.id }),
      await actions.setAssignees({ cardId: id, userIds: [] }),
      await actions.archiveCard({ cardId: id }),
    ]) expect(result).toEqual(refused);

    as(owner.user);
    must(await actions.archiveCard({ cardId: id }));
    as(person.user);
    await expect(queries.getCard(id)).rejects.toMatchObject(forbidden);
    as(owner.user);
    must(await actions.restoreCard({ cardId: id }));
    must(await actions.setAssignees({ cardId: id, userIds: [] }));
    as(person.user);
    await expect(queries.getCard(id)).rejects.toMatchObject(forbidden);
    expect(await actions.tickItem({ itemId: item.id, done: false })).toEqual(refused);
    expect(await queries.listMyTasks()).toEqual([]);
  });
});

describe("lists", () => {
  it("shows the board with its cards, and a sortable, paged list", async () => {
    const b = await board();
    const low = await card(b.id, b.todo, "Alpha low");
    const urgent = await card(b.id, b.doing, "Beta urgent");
    must(await actions.updateCard({ cardId: low, priority: "low", dueDate: "2026-12-20" }));
    must(await actions.updateCard({ cardId: urgent, priority: "urgent", dueDate: "2026-12-01" }));
    must(await actions.setAssignees({ cardId: urgent, userIds: [editor.user.id] }));
    must(await actions.addItem({ cardId: urgent, text: "One" }));

    const view = await queries.getBoard(b.id);
    expect(view.columns.map((c) => [c.name, c.cards.map((x) => x.title)])).toEqual([["To do", ["Alpha low"]], ["In progress", ["Beta urgent"]], ["Done", []]]);
    expect(view.columns[1].cards[0]).toMatchObject({ priority: "urgent", items: { done: 0, total: 1 }, comments: 0, files: 0, ticketRef: null, assignees: [{ userId: editor.user.id }] });

    const titles = async (sort: string, page = 1, pageSize = 25) => (await queries.listBoardCards({ boardId: b.id, sort, page, pageSize })).rows.map((r) => r.title);
    expect(await titles("priority")).toEqual(["Beta urgent", "Alpha low"]);
    expect(await titles("due")).toEqual(["Beta urgent", "Alpha low"]);
    expect(await titles("card")).toEqual(["Alpha low", "Beta urgent"]);
    expect(await titles("-card")).toEqual(["Beta urgent", "Alpha low"]);
    expect(await titles("column")).toEqual(["Alpha low", "Beta urgent"]);
    expect(await titles("card", 2, 1)).toEqual(["Beta urgent"]);
    expect((await queries.listBoardCards({ boardId: b.id })).info.total).toBe(2);
  });

  it("gives staff their own tasks with the board name", async () => {
    const solo = await staff("pcsolo");
    const b = await board();
    must(await boards.setMember({ boardId: b.id, userId: solo.user.id, role: "editor" }));
    const later = await card(b.id, b.todo, "Later one");
    const none = await card(b.id, b.todo, "No date one");
    const finished = await card(b.id, b.todo, "Finished one");
    must(await actions.updateCard({ cardId: later, dueDate: "2999-01-01" }));
    for (const id of [later, none, finished]) must(await actions.setAssignees({ cardId: id, userIds: [solo.user.id] }));
    must(await actions.moveCard({ cardId: finished, columnId: b.done, beforeCardId: null }));
    as(solo.user);
    const mine = await queries.listMyTasks();
    expect(mine.map((g) => [g.group, g.tasks.map((t) => t.title)])).toEqual([["later", ["Later one"]], ["no_date", ["No date one"]]]);
    expect(mine[0].tasks[0].boardName).toMatch(/^Board /);
  });
});
