import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { mentionToken } from "@/modules/messages/mentions";
import { boardName, columnsOf, staff, va, type Person, type TestUser } from "./projects-helpers";
import { noticesFor, rows } from "./support-desk-helpers";

// Comments, mentions, watching and notifications on a real database. No notice or audit row ever holds a title or a comment.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.42" }) }));

const boards = await import("@/modules/projects/board-actions");
const cards = await import("@/modules/projects/card-actions");
const comments = await import("@/modules/projects/comment-actions");
const queries = await import("@/modules/projects/card-queries");
const { runCardDueReminders } = await import("@/modules/projects/jobs");

const NO_ACCESS = "You do not have access to do that.";
const refused = { ok: false, error: NO_ACCESS };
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
let contractor: Person;
beforeAll(async () => {
  owner = await staff("pmowner");
  editor = await staff("pmeditor", "recruiter");
  viewer = await staff("pmviewer", "executive");
  outsider = await staff("pmout", "hr_admin");
  contractor = await va("pmva");
});

async function setup(title = "Confidential hiring plan") {
  as(owner.user);
  const { id: board } = must(await boards.createBoard({ name: boardName(), description: "" }));
  must(await boards.setMember({ boardId: board, userId: editor.user.id, role: "editor" }));
  must(await boards.setMember({ boardId: board, userId: viewer.user.id, role: "viewer" }));
  const [todo, , done] = await columnsOf(board);
  const { id: card } = must(await cards.createCard({ boardId: board, columnId: todo.id, title }));
  return { board, card, todo: todo.id, done: done.id };
}
const watchers = async (card: string) => (await rows<{ user_id: string }>(sql`select user_id from ops.card_watchers where card_id = ${card}`)).map((r) => r.user_id).sort();
const seenComments = async (card: string) => (await queries.getCard(card)).comments;
/** Notices of one kind for one person about one card. */
const about = async (person: Person, kind: string, card: string) => (await noticesFor(person.user.id, kind)).filter((n) => n.link?.includes(card));

describe("comments", () => {
  it("encrypts them, shows the newest edit, and lets only the author edit", async () => {
    const s = await setup();
    as(editor.user);
    const made = must(await comments.addComment({ cardId: s.card, body: "The salary band is attached." }));
    const [stored] = await rows<{ body_enc: string }>(sql`select body_enc from ops.card_comments where id = ${made.id}`);
    expect(stored.body_enc).not.toContain("salary");
    must(await comments.editComment({ commentId: made.id, body: "The band is attached." }));
    expect(await seenComments(s.card)).toMatchObject([{ id: made.id, body: "The band is attached.", edited: true, removed: false, mine: true }]);
    const revisions = await rows<{ body_enc: string }>(sql`select body_enc from ops.card_comment_revisions where comment_id = ${made.id}`);
    expect(revisions).toHaveLength(1);
    expect(revisions[0].body_enc).not.toContain("attached");

    as(owner.user);
    expect(await comments.editComment({ commentId: made.id, body: "Changed by someone else." })).toEqual(refused);
    expect(await comments.editComment({ commentId: randomUUID(), body: "Nothing there." })).toEqual(refused);
  });

  it("is removed by its author or a board owner, and then shows no text to anyone", async () => {
    const s = await setup();
    as(editor.user);
    const mine = must(await comments.addComment({ cardId: s.card, body: "Pasted by mistake." }));
    const second = must(await comments.addComment({ cardId: s.card, body: "Also a mistake." }));
    as(viewer.user);
    expect(await comments.removeComment({ commentId: mine.id })).toEqual(refused);
    as(owner.user);
    must(await comments.removeComment({ commentId: mine.id }));
    as(editor.user);
    must(await comments.removeComment({ commentId: second.id }));
    expect(await comments.editComment({ commentId: second.id, body: "Back again." })).toEqual({ ok: false, error: "That comment was removed." });
    for (const person of [owner, editor, viewer]) {
      as(person.user);
      const seen = await seenComments(s.card);
      expect(seen.map((c) => [c.removed, c.body])).toEqual([[true, ""], [true, ""]]);
      expect(JSON.stringify(seen)).not.toContain("mistake");
    }
  });

  it("is open to a viewer for reading only, and to the assigned contractor for writing", async () => {
    const s = await setup();
    as(viewer.user);
    expect(await comments.addComment({ cardId: s.card, body: "Hello" })).toEqual(refused);
    as(editor.user);
    must(await comments.addComment({ cardId: s.card, body: "Written before the VA was added." }));
    as(contractor.user);
    expect(await comments.addComment({ cardId: s.card, body: "Hello" })).toEqual(refused);
    as(owner.user);
    must(await cards.setAssignees({ cardId: s.card, userIds: [contractor.user.id] }));
    as(contractor.user);
    must(await comments.addComment({ cardId: s.card, body: "I can do this." }));
    // Decision 1: the assignee reads every comment, the earlier ones too.
    expect((await seenComments(s.card)).map((c) => c.body)).toEqual(["Written before the VA was added.", "I can do this."]);
    as(owner.user);
    must(await boards.archiveBoard({ boardId: s.board }));
    as(editor.user);
    expect(await comments.addComment({ cardId: s.card, body: "Too late" })).toEqual({ ok: false, error: "This board is archived." });
  });
});

describe("watching and notices", () => {
  it("makes the creator, assignees and commenters watchers, and lets a person stop", async () => {
    const s = await setup();
    expect(await watchers(s.card)).toEqual([owner.user.id]);
    must(await cards.setAssignees({ cardId: s.card, userIds: [contractor.user.id] }));
    as(editor.user);
    must(await comments.addComment({ cardId: s.card, body: "On it." }));
    expect(await watchers(s.card)).toEqual([owner.user.id, editor.user.id, contractor.user.id].sort());
    must(await comments.setWatching({ cardId: s.card, watching: false }));
    expect(await watchers(s.card)).toEqual([owner.user.id, contractor.user.id].sort());
    as(viewer.user);
    must(await comments.setWatching({ cardId: s.card, watching: true }));
    expect((await queries.getCard(s.card))).toMatchObject({ watching: true });
    as(outsider.user);
    expect(await comments.setWatching({ cardId: s.card, watching: true })).toEqual(refused);
  });

  it("tells watchers and the mentioned, each at the right address, with no title or text", async () => {
    const s = await setup();
    must(await cards.setAssignees({ cardId: s.card, userIds: [contractor.user.id] }));
    as(editor.user);
    const body = `Please review ${mentionToken("Viewer", viewer.user.id)} and ${mentionToken("Outsider", outsider.user.id)}: the pay band.`;
    must(await comments.addComment({ cardId: s.card, body }));

    expect(await about(viewer, "projects.mention", s.card)).toEqual([{ title: "You were mentioned on a task", body: null, link: `/projects/${s.board}?card=${s.card}` }]);
    expect(await about(outsider, "projects.mention", s.card)).toEqual([]);
    expect(await about(owner, "projects.comment", s.card)).toEqual([{ title: "New comment on a task you watch", body: null, link: `/projects/${s.board}?card=${s.card}` }]);
    expect(await about(contractor, "projects.comment", s.card)).toEqual([{ title: "New comment on a task you watch", body: null, link: `/tasks?card=${s.card}` }]);
    expect(await about(editor, "projects.comment", s.card)).toEqual([]);
    expect(await about(viewer, "projects.comment", s.card)).toEqual([]);

    const written = JSON.stringify([
      await rows(sql`select title, body, link from ops.notifications where kind like 'projects.%'`),
      await rows(sql`select action, metadata, before, after from ops.audit_log where action like 'projects.%'`),
    ]);
    for (const text of ["Confidential", "pay band", "Please review"]) expect(written).not.toContain(text);
  });

  it("tells only the newly assigned person, and never the person who did it", async () => {
    const s = await setup();
    must(await cards.setAssignees({ cardId: s.card, userIds: [editor.user.id, owner.user.id] }));
    must(await cards.setAssignees({ cardId: s.card, userIds: [editor.user.id, owner.user.id, contractor.user.id] }));
    expect(await about(editor, "projects.assigned", s.card)).toEqual([{ title: "A task was assigned to you", body: null, link: `/projects/${s.board}?card=${s.card}` }]);
    expect(await about(contractor, "projects.assigned", s.card)).toEqual([{ title: "A task was assigned to you", body: null, link: `/tasks?card=${s.card}` }]);
    expect(await about(owner, "projects.assigned", s.card)).toEqual([]);
  });

  // Review Focus 2
  it("stops telling a removed member, someone who lost their role and an archived account", async () => {
    const leaving = await staff("pmleaving");
    const demoted = await staff("pmdemoted");
    const gone = await staff("pmgone");
    const s = await setup();
    for (const p of [leaving, demoted, gone]) {
      as(owner.user);
      must(await boards.setMember({ boardId: s.board, userId: p.user.id, role: "editor" }));
      as(p.user);
      must(await comments.setWatching({ cardId: s.card, watching: true }));
    }
    as(owner.user);
    must(await boards.removeMember({ boardId: s.board, userId: leaving.user.id }));
    await rows(sql`delete from core.user_roles where user_id = ${demoted.user.id} and role_slug <> 'employee'`);
    await rows(sql`update core.users set archived_at = now() where id = ${gone.user.id}`);
    as(editor.user);
    must(await comments.addComment({ cardId: s.card, body: `${mentionToken("L", leaving.user.id)} ${mentionToken("D", demoted.user.id)} hello` }));
    for (const p of [leaving, demoted, gone]) expect([...(await about(p, "projects.comment", s.card)), ...(await about(p, "projects.mention", s.card))]).toEqual([]);
  });

  it("reminds assignees the day before, once per due date, not for finished or archived cards", async () => {
    const s = await setup();
    const open = s.card;
    const more = async (title: string) => must(await cards.createCard({ boardId: s.board, columnId: s.todo, title })).id;
    const finished = await more("Finished card");
    const archived = await more("Archived card");
    for (const id of [open, finished, archived]) {
      must(await cards.setAssignees({ cardId: id, userIds: [contractor.user.id] }));
      must(await cards.updateCard({ cardId: id, dueDate: "2031-03-10" }));
    }
    must(await cards.moveCard({ cardId: finished, columnId: s.done, beforeCardId: null }));
    must(await cards.archiveCard({ cardId: archived }));

    await runCardDueReminders("2031-03-08");
    expect(await about(contractor, "projects.due", open)).toEqual([]);
    expect(await runCardDueReminders("2031-03-09")).toEqual({ told: 1 });
    expect(await about(contractor, "projects.due", open)).toEqual([{ title: "A task of yours is due tomorrow", body: null, link: `/tasks?card=${open}` }]);
    expect(await about(contractor, "projects.due", finished)).toEqual([]);
    expect(await about(contractor, "projects.due", archived)).toEqual([]);
    expect(await runCardDueReminders("2031-03-09")).toEqual({ told: 0 });

    must(await cards.updateCard({ cardId: open, dueDate: "2031-03-12" }));
    expect(await runCardDueReminders("2031-03-11")).toEqual({ told: 1 });
    expect(await about(contractor, "projects.due", open)).toHaveLength(2);
  });
});
