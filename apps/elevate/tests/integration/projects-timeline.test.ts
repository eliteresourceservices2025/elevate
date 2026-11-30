import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { boardName, columnsOf, staff, va, type Person, type TestUser } from "./projects-helpers";
import { rows } from "./support-desk-helpers";

// The timeline on a real database: which cards the shown days hold, and who may read it.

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
  owner = await staff("ptlowner");
  viewer = await staff("ptlviewer", "executive");
  outsider = await staff("ptlout", "hr_admin");
  assignee = await va("ptlva");
});

async function board() {
  as(owner.user);
  const { id } = must(await boards.createBoard({ name: boardName(), description: "" }));
  must(await boards.setMember({ boardId: id, userId: viewer.user.id, role: "viewer" }));
  const [todo, doing, done] = await columnsOf(id);
  const add = async (title: string, startDate: string | null, dueDate: string | null, columnId = todo!.id) => {
    as(owner.user);
    const cardId = must(await actions.createCard({ boardId: id, columnId, title })).id;
    if (startDate || dueDate) must(await actions.updateCard({ cardId, startDate, dueDate }));
    return cardId;
  };
  return { id, todo: todo!.id, doing: doing!.id, done: done!.id, add };
}

const input = (boardId: string) => ({ boardId, from: "2026-11-29", zoom: "weeks" });

describe("the timeline", () => {
  it("holds the cards whose days touch the shown range, in board order, and open undated cards apart", async () => {
    const b = await board();
    await b.add("Outside before", "2026-11-01", "2026-11-28");
    await b.add("Second column", "2026-12-01", "2026-12-02", b.doing);
    await b.add("Overlaps the start", "2026-11-01", "2026-11-29");
    await b.add("Overlaps the end", "2026-12-26", "2027-02-01");
    await b.add("Outside after", "2026-12-27", "2026-12-28");
    await b.add("Due only", null, "2026-12-10");
    await b.add("Start only", "2026-12-11", null);
    await b.add("Finished", null, "2026-12-12", b.done);
    const reversed = await b.add("Saved reversed", null, "2026-12-13");
    await rows(sql`update ops.cards set start_date = '2027-03-01' where id = ${reversed}`);
    await b.add("No dates", null, null);
    await b.add("Finished without dates", null, null, b.done);
    const gone = await b.add("Archived", null, "2026-12-14");
    must(await actions.archiveCard({ cardId: gone }));

    const view = await queries.getTimeline(input(b.id));
    expect(view).toMatchObject({ zoom: "weeks", first: "2026-11-29", last: "2026-12-26", days: 28 });
    expect(view.columns.map((c) => c.name)).toEqual(["To do", "In progress", "Done"]);
    expect(view.dated.map((c) => c.title)).toEqual(["Overlaps the start", "Overlaps the end", "Due only", "Start only", "Saved reversed", "Second column", "Finished"]);
    expect(view.dated.find((c) => c.title === "Finished")).toMatchObject({ done: true, columnId: b.done });
    expect(view.undated.map((c) => c.title)).toEqual(["No dates"]);
  });

  it("defaults to weeks around today for an odd address", async () => {
    const b = await board();
    const view = await queries.getTimeline({ boardId: b.id, from: "soon", zoom: "years" });
    expect(view.zoom).toBe("weeks");
    expect(view.days).toBe(28);
    expect(view.first <= view.today && view.today <= view.last).toBe(true);
  });

  it("is for members only: a viewer reads it, an outsider, a removed member and an assigned VA do not", async () => {
    const b = await board();
    const cardId = await b.add("Assigned", null, "2026-12-04");
    must(await actions.setAssignees({ cardId, userIds: [assignee.user.id] }));
    as(viewer.user);
    expect((await queries.getTimeline(input(b.id))).dated[0]).toMatchObject({ assignees: [{ userId: assignee.user.id }] });
    for (const who of [outsider.user, assignee.user]) {
      as(who);
      await expect(queries.getTimeline(input(b.id))).rejects.toMatchObject(forbidden);
    }
    as(owner.user);
    must(await boards.removeMember({ boardId: b.id, userId: viewer.user.id }));
    as(viewer.user);
    await expect(queries.getTimeline(input(b.id))).rejects.toMatchObject(forbidden);
  });
});
