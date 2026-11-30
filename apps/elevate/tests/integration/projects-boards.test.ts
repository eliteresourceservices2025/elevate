import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { audits, boardName, columnsOf, roleOn, staff, va, type Person, type TestUser } from "./projects-helpers";
import { noticesFor, rows } from "./support-desk-helpers";

// Boards, members, columns and labels on a real database: who gets in, who may change what, and what a person who does not belong sees.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.42" }) }));

const actions = await import("@/modules/projects/board-actions");
const queries = await import("@/modules/projects/board-queries");
const { boardAccess } = await import("@/modules/projects/service");
const { db } = await import("@/lib/db");

const NO_ACCESS = "You do not have access to do that.";
const refused = { ok: false, error: NO_ACCESS };
const ARCHIVED = { ok: false, error: "This board is archived." };
const as = (u: TestUser) => {
  current.user = u;
};
const forbidden = { name: "ForbiddenError" };

let owner: Person;
let hr: Person;
let editor: Person;
let viewer: Person;
let outsider: Person;
beforeAll(async () => {
  owner = await staff("pbowner");
  hr = await staff("pbhr", "hr_admin");
  editor = await staff("pbeditor", "recruiter");
  viewer = await staff("pbviewer", "executive");
  outsider = await staff("pbout");
});

async function newBoard(creator: Person = owner, name = boardName()) {
  as(creator.user);
  const made = await actions.createBoard({ name, description: "What this board is for." });
  if (!made.ok) throw new Error(made.error);
  return made.data.id;
}
async function boardWithTeam() {
  const id = await newBoard();
  for (const [person, role] of [[editor, "editor"], [viewer, "viewer"]] as const) {
    const added = await actions.setMember({ boardId: id, userId: person.user.id, role });
    if (!added.ok) throw new Error(added.error);
  }
  return id;
}
const access = (person: Person, boardId: string) => boardAccess(db, person.user, boardId);

describe("creating a board", () => {
  it("makes the creator the owner, with the three default columns", async () => {
    const id = await newBoard();
    expect(await roleOn(id, owner.user.id)).toBe("owner");
    expect((await columnsOf(id)).map((c) => [c.name, c.is_done])).toEqual([["To do", false], ["In progress", false], ["Done", true]]);
    expect(await audits(id, "projects.board_create")).toHaveLength(1);
    expect(JSON.stringify(await audits(id, "projects.board_create"))).not.toContain("What this board");
  });

  it("checks the name and description", async () => {
    as(owner.user);
    expect((await actions.createBoard({ name: "ab", description: "" })).ok).toBe(false);
    expect((await actions.createBoard({ name: "x".repeat(81), description: "" })).ok).toBe(false);
    expect((await actions.createBoard({ name: "Fine name", description: "y".repeat(2001) })).ok).toBe(false);
  });

  it("is not for contractors", async () => {
    const person = await va();
    as(person.user);
    expect(await actions.createBoard({ name: "A VA board", description: "" })).toEqual(refused);
  });
});

describe("members", () => {
  it("adds staff only", async () => {
    const id = await newBoard();
    const person = await va();
    for (const userId of [person.user.id, randomUUID()]) expect(await actions.setMember({ boardId: id, userId, role: "viewer" })).toEqual({ ok: false, error: "Only staff can join a board." });
    expect((await actions.setMember({ boardId: id, userId: editor.user.id, role: "editor" })).ok).toBe(true);
    expect(await roleOn(id, editor.user.id)).toBe("editor");
  });

  it("never leaves a board without an owner", async () => {
    const id = await newBoard();
    const keep = { ok: false, error: "A board needs at least one owner. Make someone else an owner first." };
    expect(await actions.removeMember({ boardId: id, userId: owner.user.id })).toEqual(keep);
    expect(await actions.setMember({ boardId: id, userId: owner.user.id, role: "editor" })).toEqual(keep);
    await actions.setMember({ boardId: id, userId: editor.user.id, role: "owner" });
    expect((await actions.setMember({ boardId: id, userId: owner.user.id, role: "editor" })).ok).toBe(true);
  });

  it("does not count an archived account as the other owner", async () => {
    const gone = await staff("pbgone");
    const id = await newBoard();
    await actions.setMember({ boardId: id, userId: gone.user.id, role: "owner" });
    await rows(sql`update core.users set archived_at = now() where id = ${gone.user.id}`);
    expect((await actions.removeMember({ boardId: id, userId: owner.user.id })).ok).toBe(false);
    expect((await actions.removeMember({ boardId: id, userId: gone.user.id })).ok).toBe(true);
  });

  it("lets only owners change them", async () => {
    const id = await boardWithTeam();
    for (const person of [editor, viewer, outsider, hr]) {
      as(person.user);
      expect(await actions.setMember({ boardId: id, userId: outsider.user.id, role: "editor" })).toEqual(refused);
      expect(await actions.removeMember({ boardId: id, userId: owner.user.id })).toEqual(refused);
    }
  });

  it("keeps everyone else out, HR included until they join", async () => {
    const id = await newBoard();
    for (const person of [outsider, hr]) await expect(access(person, id)).rejects.toMatchObject(forbidden);
    await expect(access(owner, randomUUID())).rejects.toMatchObject(forbidden);
    as(hr.user);
    expect((await actions.joinBoard({ boardId: id })).ok).toBe(true);
    expect((await access(hr, id)).role).toBe("editor");
    expect(await actions.joinBoard({ boardId: id })).toEqual({ ok: false, error: "You are already on this board." });
    expect(await audits(id, "projects.board_join")).toHaveLength(1);
    expect(await noticesFor(owner.user.id, "projects.joined")).toContainEqual({ title: "Someone joined your board", body: null, link: `/projects/${id}` });

    as(editor.user);
    expect(await actions.joinBoard({ boardId: id })).toEqual(refused);
  });

  // Review Focus 2
  it("refuses a removed member, an archived account and someone who lost every staff role", async () => {
    const removed = await staff("pbremoved");
    const archived = await staff("pbarch");
    const demoted = await staff("pbdemoted");
    const id = await newBoard();
    for (const p of [removed, archived, demoted]) await actions.setMember({ boardId: id, userId: p.user.id, role: "editor" });
    for (const p of [removed, archived, demoted]) expect((await access(p, id)).role).toBe("editor");

    await actions.removeMember({ boardId: id, userId: removed.user.id });
    await rows(sql`update core.users set archived_at = now() where id = ${archived.user.id}`);
    await rows(sql`delete from core.user_roles where user_id = ${demoted.user.id} and role_slug <> 'employee'`);
    await expect(access(removed, id)).rejects.toMatchObject(forbidden);
    // The session may still carry the old roles; the database is what counts.
    await expect(access(archived, id)).rejects.toMatchObject(forbidden);
    await expect(access(demoted, id)).rejects.toMatchObject(forbidden);
  });

  it("hands a board over, by its owner or by HR", async () => {
    const id = await boardWithTeam();
    as(editor.user);
    expect(await actions.transferOwnership({ boardId: id, userId: editor.user.id })).toEqual(refused);
    as(owner.user);
    expect((await actions.transferOwnership({ boardId: id, userId: editor.user.id })).ok).toBe(true);
    expect(await roleOn(id, editor.user.id)).toBe("owner");
    expect(await roleOn(id, owner.user.id)).toBe("editor");

    as(hr.user);
    const person = await va();
    expect(await actions.transferOwnership({ boardId: id, userId: person.user.id })).toEqual({ ok: false, error: "Only staff can join a board." });
    // HR taking a board over is a way in, so the owner is told, the same as joining.
    const before = (await noticesFor(editor.user.id, "projects.joined")).length;
    expect((await actions.transferOwnership({ boardId: id, userId: hr.user.id })).ok).toBe(true);
    expect(await roleOn(id, hr.user.id)).toBe("owner");
    expect(await noticesFor(editor.user.id, "projects.joined")).toHaveLength(before + 1);
    expect(await audits(id, "projects.board_transfer")).toHaveLength(2);
  });
});

describe("columns and labels", () => {
  it("lets owners and editors shape the board, not viewers or outsiders", async () => {
    const id = await boardWithTeam();
    const [first, second] = await columnsOf(id);
    for (const person of [viewer, outsider]) {
      as(person.user);
      for (const result of [
        await actions.addColumn({ boardId: id, name: "Waiting" }),
        await actions.renameColumn({ columnId: first.id, name: "Renamed" }),
        await actions.moveColumn({ columnId: first.id, beforeColumnId: null }),
        await actions.setColumnDone({ columnId: first.id, isDone: true }),
        await actions.archiveColumn({ columnId: second.id }),
        await actions.addLabel({ boardId: id, name: "Urgent", tone: "warning" }),
      ]) expect(result).toEqual(refused);
    }
    as(editor.user);
    expect((await actions.addColumn({ boardId: id, name: "Waiting" })).ok).toBe(true);
    expect((await actions.renameColumn({ columnId: first.id, name: "Backlog" })).ok).toBe(true);
    expect((await actions.moveColumn({ columnId: first.id, beforeColumnId: null })).ok).toBe(true);
    expect((await columnsOf(id)).map((c) => c.name)).toEqual(["In progress", "Done", "Waiting", "Backlog"]);
    expect((await actions.moveColumn({ columnId: first.id, beforeColumnId: second.id })).ok).toBe(true);
    expect((await columnsOf(id)).map((c) => c.name)).toEqual(["Backlog", "In progress", "Done", "Waiting"]);
  });

  it("keeps at most 12 columns and never removes the last one", async () => {
    const id = await newBoard();
    for (let i = 4; i <= 12; i++) expect((await actions.addColumn({ boardId: id, name: `Column ${i}` })).ok).toBe(true);
    expect(await actions.addColumn({ boardId: id, name: "Thirteen" })).toEqual({ ok: false, error: "A board has 12 columns at most." });
    const all = await columnsOf(id);
    for (const column of all.slice(1)) expect((await actions.archiveColumn({ columnId: column.id })).ok).toBe(true);
    expect(await actions.archiveColumn({ columnId: all[0].id })).toEqual({ ok: false, error: "A board needs at least one column." });
  });

  it("does not remove a column that has cards", async () => {
    const id = await newBoard();
    const [first] = await columnsOf(id);
    await rows(sql`insert into ops.cards (board_id, column_id, rank, title, created_by) values (${id}, ${first.id}, 'i', 'A card', ${owner.user.id})`);
    expect(await actions.archiveColumn({ columnId: first.id })).toEqual({ ok: false, error: "Move or archive the cards in this column first." });
    await rows(sql`update ops.cards set archived_at = now() where board_id = ${id}`);
    expect((await actions.archiveColumn({ columnId: first.id })).ok).toBe(true);
  });

  it("keeps labels, 20 at most", async () => {
    const id = await newBoard();
    const made = await actions.addLabel({ boardId: id, name: "Hiring", tone: "info" });
    if (!made.ok) throw new Error(made.error);
    expect((await actions.updateLabel({ labelId: made.data.id, name: "Recruiting", tone: "success" })).ok).toBe(true);
    expect((await actions.addLabel({ boardId: id, name: "Bad", tone: "purple" })).ok).toBe(false);
    for (let i = 2; i <= 20; i++) await actions.addLabel({ boardId: id, name: `Label ${i}`, tone: "neutral" });
    expect(await actions.addLabel({ boardId: id, name: "Too many", tone: "neutral" })).toEqual({ ok: false, error: "A board has 20 labels at most." });
    expect((await actions.archiveLabel({ labelId: made.data.id })).ok).toBe(true);
    expect((await queries.getBoardSettings(id)).labels).toHaveLength(19);
  });

  it("moves the board's version with every change", async () => {
    const id = await newBoard();
    const [first] = await columnsOf(id);
    const before = await queries.boardVersion(id);
    await actions.renameColumn({ columnId: first.id, name: "Backlog" });
    expect(await queries.boardVersion(id)).toBe(before + 1);
    as(outsider.user);
    await expect(queries.boardVersion(id)).rejects.toMatchObject(forbidden);
  });
});

describe("archiving", () => {
  it("is for owners and HR, and an archived board refuses changes until restored", async () => {
    const id = await boardWithTeam();
    const [first] = await columnsOf(id);
    as(editor.user);
    expect(await actions.archiveBoard({ boardId: id })).toEqual(refused);
    as(owner.user);
    expect((await actions.archiveBoard({ boardId: id })).ok).toBe(true);
    for (const result of [
      await actions.updateBoard({ boardId: id, name: "New name", description: "" }),
      await actions.addColumn({ boardId: id, name: "Late" }),
      await actions.renameColumn({ columnId: first.id, name: "Late" }),
      await actions.addLabel({ boardId: id, name: "Late", tone: "neutral" }),
      await actions.setMember({ boardId: id, userId: outsider.user.id, role: "viewer" }),
      await actions.transferOwnership({ boardId: id, userId: editor.user.id }),
    ]) expect(result).toEqual(ARCHIVED);
    // Taking access away is never blocked.
    expect((await actions.removeMember({ boardId: id, userId: viewer.user.id })).ok).toBe(true);
    as(hr.user);
    expect((await actions.restoreBoard({ boardId: id })).ok).toBe(true);
    as(owner.user);
    expect((await actions.updateBoard({ boardId: id, name: "New name", description: "" })).ok).toBe(true);
  });
});

describe("the board lists", () => {
  it("shows a person their boards with counts, and HR every board by name only", async () => {
    const name = boardName();
    const id = await newBoard(owner, name);
    const [first] = await columnsOf(id);
    await rows(sql`insert into ops.cards (board_id, column_id, rank, title, due_date, created_by) values
      (${id}, ${first.id}, 'i', 'A very private card title', '2000-01-01', ${owner.user.id}),
      (${id}, ${first.id}, 'j', 'Another private title', null, ${owner.user.id})`);

    as(owner.user);
    const mine = (await queries.listMyBoards({ archived: false })).find((b) => b.id === id);
    expect(mine).toMatchObject({ name, role: "owner", openCount: 2, overdueCount: 1 });
    as(outsider.user);
    expect((await queries.listMyBoards({ archived: false })).some((b) => b.id === id)).toBe(false);
    await expect(queries.listAllBoards({ archived: false })).rejects.toMatchObject(forbidden);
    await expect(queries.getBoardSettings(id)).rejects.toMatchObject(forbidden);

    as(hr.user);
    const all = await queries.listAllBoards({ archived: false });
    expect(all.find((b) => b.id === id)).toMatchObject({ name, memberCount: 1, myRole: null });
    expect(JSON.stringify(all)).not.toContain("private");
  });
});
