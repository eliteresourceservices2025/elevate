import { beforeAll, describe, expect, it, vi } from "vitest";
import { boardName, columnsOf, staff, va, type Person, type TestUser } from "./projects-helpers";

// The calendar on a real database: which cards a month holds, and who may read it.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.42" }) }));

const boards = await import("@/modules/projects/board-actions");
const actions = await import("@/modules/projects/card-actions");
const queries = await import("@/modules/projects/card-queries");

const forbidden = { name: "ForbiddenError" };
const as = (u: TestUser) => {
  current.user = u;
};
const must = <T>(result: { ok: true; data: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error);
  return result.data;
};

let owner: Person;
let viewer: Person;
let outsider: Person;
let assignee: Person;
beforeAll(async () => {
  owner = await staff("pkowner");
  viewer = await staff("pkviewer", "executive");
  outsider = await staff("pkout", "hr_admin");
  assignee = await va("pkva");
});

async function board() {
  as(owner.user);
  const { id } = must(await boards.createBoard({ name: boardName(), description: "" }));
  must(await boards.setMember({ boardId: id, userId: viewer.user.id, role: "viewer" }));
  const [todo, , done] = await columnsOf(id);
  const add = async (title: string, dueDate: string | null, columnId = todo.id) => {
    as(owner.user);
    const cardId = must(await actions.createCard({ boardId: id, columnId, title })).id;
    if (dueDate) must(await actions.updateCard({ cardId, dueDate }));
    return cardId;
  };
  return { id, todo: todo.id, done: done.id, add };
}

describe("the calendar", () => {
  it("holds the cards due inside the shown weeks, in date order, and open cards without a date apart", async () => {
    const b = await board();
    await b.add("Outside before", "2026-11-28");
    await b.add("Later in the month", "2026-12-20");
    await b.add("Leading day", "2026-11-29");
    await b.add("Trailing day", "2027-01-02");
    await b.add("Outside after", "2027-01-03");
    await b.add("Finished with a date", "2026-12-10", b.done);
    await b.add("No date", null);
    await b.add("Finished without a date", null, b.done);
    const gone = await b.add("Archived", "2026-12-11");
    must(await actions.archiveCard({ cardId: gone }));
    const goneUndated = await b.add("Archived without date", null);
    must(await actions.archiveCard({ cardId: goneUndated }));

    const view = await queries.getCalendar({ boardId: b.id, month: "2026-12" });
    expect(view.month).toBe("2026-12");
    expect(view.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(view.dated.map((c) => [c.title, c.dueDate, c.done])).toEqual([
      ["Leading day", "2026-11-29", false],
      ["Finished with a date", "2026-12-10", true],
      ["Later in the month", "2026-12-20", false],
      ["Trailing day", "2027-01-02", false],
    ]);
    expect(view.undated.map((c) => c.title)).toEqual(["No date"]);
  });

  it("falls back to this month for a month that is not one", async () => {
    const b = await board();
    const view = await queries.getCalendar({ boardId: b.id, month: "nonsense" });
    expect(view.month).toBe(view.today.slice(0, 7));
  });

  it("is for members only: a viewer reads it, an outsider, a removed member and an assigned VA do not", async () => {
    const b = await board();
    const cardId = await b.add("Assigned", "2026-12-04");
    must(await actions.setAssignees({ cardId, userIds: [assignee.user.id] }));
    as(viewer.user);
    expect((await queries.getCalendar({ boardId: b.id, month: "2026-12" })).dated).toHaveLength(1);
    for (const who of [outsider.user, assignee.user]) {
      as(who);
      await expect(queries.getCalendar({ boardId: b.id, month: "2026-12" })).rejects.toMatchObject(forbidden);
    }
    as(owner.user);
    must(await boards.removeMember({ boardId: b.id, userId: viewer.user.id }));
    as(viewer.user);
    await expect(queries.getCalendar({ boardId: b.id, month: "2026-12" })).rejects.toMatchObject(forbidden);
  });
});
