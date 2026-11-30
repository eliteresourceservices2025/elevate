import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { mentionToken } from "@/modules/messages/mentions";
import { FakeStorage, PDF_BYTES } from "./fake-storage";
import { audits, boardName, columnsOf, roleOn, staff, va, type Person, type TestUser } from "./projects-helpers";
import { makeUser, rows, sealed } from "./support-desk-helpers";

// Fixes made after the whole-branch review: removed files are destroyed, a restore race, archived watching, who can be assigned,
// what an assignee's comments carry, leaving a board, uploads without holding the board, and one view audit per visit.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.42" }) }));

const { setDocumentStorage } = await import("@/modules/documents/storage");
const boards = await import("@/modules/projects/board-actions");
const cards = await import("@/modules/projects/card-actions");
const comments = await import("@/modules/projects/comment-actions");
const files = await import("@/modules/projects/file-actions");
const queries = await import("@/modules/projects/card-queries");
const link = await import("@/modules/projects/ticket-link-actions");

const fake = new FakeStorage();
const refused = { ok: false, error: "You do not have access to do that." };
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
beforeAll(async () => {
  setDocumentStorage(fake);
  owner = await staff("fuowner", "hr_admin");
  editor = await staff("fueditor");
  viewer = await staff("fuviewer", "executive");
});

async function setup() {
  as(owner.user);
  const name = boardName();
  const { id: board } = must(await boards.createBoard({ name, description: "" }));
  must(await boards.setMember({ boardId: board, userId: editor.user.id, role: "editor" }));
  must(await boards.setMember({ boardId: board, userId: viewer.user.id, role: "viewer" }));
  const [todo] = await columnsOf(board);
  const { id: card } = must(await cards.createCard({ boardId: board, columnId: todo.id, title: "A card" }));
  return { board, card, todo: todo.id, name };
}

async function uploaded(card: string) {
  const asked = must(await files.requestCardUpload({ cardId: card, name: "a.pdf", mime: "application/pdf", size: PDF_BYTES.length }));
  fake.put("project-files", asked.path, PDF_BYTES);
  must(await files.finalizeCardUpload({ fileId: asked.fileId }));
  return asked;
}
const stored = (path: string) => fake.objects.has(fake.key("project-files", path));
const removedAt = async (fileId: string) => (await rows<{ removed_at: Date | null }>(sql`select removed_at from ops.card_files where id = ${fileId}`))[0].removed_at;

describe("removing a file", () => {
  it("destroys the stored file", async () => {
    const s = await setup();
    const made = await uploaded(s.card);
    must(await files.removeCardFile({ fileId: made.fileId }));
    expect(stored(made.path)).toBe(false);
    expect(await removedAt(made.fileId)).not.toBeNull();
  });

  it("stays unremoved, to try again, when storage cannot delete it", async () => {
    const s = await setup();
    const made = await uploaded(s.card);
    fake.failRemovals = 1;
    expect((await files.removeCardFile({ fileId: made.fileId })).ok).toBe(false);
    expect(stored(made.path)).toBe(true);
    expect(await removedAt(made.fileId)).toBeNull();
    expect(await audits(s.card, "projects.file_remove")).toEqual([]);
    must(await files.removeCardFile({ fileId: made.fileId }));
    expect(stored(made.path)).toBe(false);
  });
});

describe("checking an upload", () => {
  it("reads the file without holding the board", async () => {
    const s = await setup();
    const asked = must(await files.requestCardUpload({ cardId: s.card, name: "a.pdf", mime: "application/pdf", size: PDF_BYTES.length }));
    fake.put("project-files", asked.path, PDF_BYTES);
    const read = fake.read.bind(fake);
    let boardFree: boolean | null = null;
    const spy = vi.spyOn(fake, "read").mockImplementation(async (bucket, path) => {
      // NOWAIT fails at once when another transaction holds the row.
      boardFree = await db
        .transaction((tx) => tx.execute(sql`select 1 from ops.boards where id = ${s.board} for update nowait`))
        .then(() => true, () => false);
      return read(bucket, path);
    });
    must(await files.finalizeCardUpload({ fileId: asked.fileId }));
    spy.mockRestore();
    expect(boardFree).toBe(true);
  });
});

describe("restoring a ticket's card", () => {
  it("says the ticket has another task when one is being made at the same moment", async () => {
    const requester = await va("fusender");
    const t = sealed();
    await rows(sql`insert into ops.support_tickets (id, requester_user_id, employee_id, category, route, subject_enc, body_enc, first_reply_due_at)
      values (${t.id}, ${requester.user.id}, ${requester.employeeId}, 'device', 'desk', ${t.subject}, ${t.body}, now() + interval '1 day')`);
    const s = await setup();
    const { cardId } = must(await link.createCardFromTicket({ ticketId: t.id, boardId: s.board, columnId: s.todo, title: "From a ticket" }));
    must(await cards.archiveCard({ cardId }));
    // The other task goes on a second board, so the two share only the ticket.
    const second = await setup();

    // Another handler is half way through making the new task: the ticket is held and the card is not committed yet.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let ready!: () => void;
    const started = new Promise<void>((resolve) => (ready = resolve));
    const other = db.transaction(async (tx) => {
      await tx.execute(sql`select id from ops.support_tickets where id = ${t.id} for update`);
      await tx.execute(sql`insert into ops.cards (board_id, column_id, title, rank, created_by, ticket_id)
        select ${second.board}, ${second.todo}, 'The other task', rank, created_by, ${t.id} from ops.cards where id = ${cardId}`);
      ready();
      await held;
    });
    await started;
    const restoring = cards.restoreCard({ cardId });
    await new Promise((resolve) => setTimeout(resolve, 500));
    release();
    await other;
    expect(await restoring).toEqual({ ok: false, error: "The ticket has another task now." });
  });
});

describe("watching", () => {
  it("cannot be changed on an archived card or board", async () => {
    const s = await setup();
    must(await cards.archiveCard({ cardId: s.card }));
    expect(await comments.setWatching({ cardId: s.card, watching: false })).toEqual({ ok: false, error: "This task is archived." });
    must(await cards.restoreCard({ cardId: s.card }));
    must(await boards.archiveBoard({ boardId: s.board }));
    expect(await comments.setWatching({ cardId: s.card, watching: false })).toEqual({ ok: false, error: "This board is archived." });
  });
});

describe("who can be assigned", () => {
  it("leaves out an account with no role", async () => {
    const s = await setup();
    const nobody = await makeUser("funobody", []);
    const detail = await queries.getCard(s.card);
    expect("assignable" in detail && detail.assignable.some((p) => p.userId === nobody.id)).toBe(false);
    expect(await cards.setAssignees({ cardId: s.card, userIds: [nobody.id] })).toEqual({ ok: false, error: "That person cannot be assigned." });
  });
});

describe("the comments an assignee reads", () => {
  it("carry no account ids and no email addresses", async () => {
    const s = await setup();
    const person = await va();
    // A staff member with no people record, who would otherwise show as an email address.
    const nameless = await makeUser("funameless", ["team_lead", "employee"]);
    must(await boards.setMember({ boardId: s.board, userId: nameless.id, role: "editor" }));
    must(await cards.setAssignees({ cardId: s.card, userIds: [person.user.id] }));
    as(nameless);
    must(await comments.addComment({ cardId: s.card, body: `Ask ${mentionToken("Pat", editor.user.id)} and ${mentionToken(nameless.email, nameless.id)}.` }));

    as(person.user);
    const seen = await queries.getCard(s.card);
    expect(seen.comments).toHaveLength(1);
    expect(seen.comments[0]).toMatchObject({ authorName: "Staff member", body: "Ask @Pat and @Staff member." });
    const sent = JSON.stringify(seen);
    expect(sent).not.toContain(editor.user.id);
    expect(sent).not.toContain(nameless.id);
    expect(sent).not.toContain("@example.com");

    // A member still reads the comment as it was written.
    as(owner.user);
    expect((await queries.getCard(s.card)).comments[0].body).toContain(editor.user.id);
  });
});

describe("leaving a board", () => {
  it("lets any member take themselves off, with their assignments, but not the last owner", async () => {
    const s = await setup();
    must(await cards.setAssignees({ cardId: s.card, userIds: [viewer.user.id] }));
    as(viewer.user);
    expect(await boards.removeMember({ boardId: s.board, userId: editor.user.id })).toEqual(refused);
    must(await boards.removeMember({ boardId: s.board, userId: viewer.user.id }));
    expect(await roleOn(s.board, viewer.user.id)).toBeNull();
    expect(await rows(sql`select 1 from ops.card_assignees where card_id = ${s.card}`)).toEqual([]);
    await expect(queries.getBoard(s.board)).rejects.toMatchObject({ name: "ForbiddenError" });
    // Gone means gone: a second try finds no board.
    expect(await boards.removeMember({ boardId: s.board, userId: viewer.user.id })).toEqual(refused);

    as(owner.user);
    expect((await boards.removeMember({ boardId: s.board, userId: owner.user.id })).ok).toBe(false);
    expect(await roleOn(s.board, owner.user.id)).toBe("owner");
  });
});

describe("the view audit", () => {
  it("records opening a card once per visit, not on every reload", async () => {
    const s = await setup();
    await queries.getCard(s.card);
    await queries.getCard(s.card);
    expect(await audits(s.card, "projects.card_view")).toHaveLength(1);
    // Someone else opening it is their own visit.
    as(editor.user);
    await queries.getCard(s.card);
    expect(await audits(s.card, "projects.card_view")).toHaveLength(2);
    // Coming back later is a new visit. (The audit log cannot be rewritten, so time is moved forward instead.)
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(Date.now() + 11 * 60_000) });
    try {
      await queries.getCard(s.card);
    } finally {
      vi.useRealTimers();
    }
    expect(await audits(s.card, "projects.card_view")).toHaveLength(3);
  });
});
