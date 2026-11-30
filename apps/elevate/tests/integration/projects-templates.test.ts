import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { audits, boardName, columnsOf, staff, va, type Person, type TestUser } from "./projects-helpers";
import { rows, sealed, uniq } from "./support-desk-helpers";

// Saving a board as a template and managing templates, on a real database: what is copied, what never is, and who may do it.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.42" }) }));

const boards = await import("@/modules/projects/board-actions");
const actions = await import("@/modules/projects/card-actions");
const comments = await import("@/modules/projects/comment-actions");
const templates = await import("@/modules/projects/template-actions");
const queries = await import("@/modules/projects/template-queries");
const { templateContent, templateContext } = await import("@/modules/projects/service");
const { BUILTIN_TEMPLATES } = await import("@/modules/projects/builtin-templates");
const { db } = await import("@/lib/db");
const { fieldCrypto } = await import("@/lib/crypto");

const forbidden = { name: "ForbiddenError" };
const refused = { ok: false, error: "You do not have access to do that." };
const as = (u: TestUser) => {
  current.user = u;
};
const must = <T>(result: { ok: true; data: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error);
  return result.data;
};
const KEY = "2026-12-01";

let hr: Person;
let lead: Person;
let person: Person;
beforeAll(async () => {
  hr = await staff("tphr", "hr_admin");
  lead = await staff("tplead");
  person = await va("tpva");
});
beforeEach(async () => {
  // At most 50 live templates are allowed, and this database is shared by the whole run.
  await rows(sql`update ops.board_templates set archived_at = now() where archived_at is null`);
});

const templateName = () => `Template ${uniq("t")}`;
/** What the save form sends: the fields, and the board version its preview was read at (here: now). */
const input = async (boardId: string, name = templateName()) => {
  const [board] = await rows<{ version: number }>(sql`select version from ops.boards where id = ${boardId}`);
  return { boardId, name, description: "Monthly checks.", dateLabel: "First day", keyDate: KEY, version: board!.version };
};

/** HR's board with one ordinary task and everything a template must leave out. */
async function busyBoard() {
  as(hr.user);
  const { id } = must(await boards.createBoard({ name: boardName(), description: "SECRET board words" }));
  must(await boards.setMember({ boardId: id, userId: lead.user.id, role: "owner" }));
  const [todo, , done] = await columnsOf(id);
  const keep = must(await boards.addLabel({ boardId: id, name: "Checks", tone: "info" }));
  const dropped = must(await boards.addLabel({ boardId: id, name: "SECRET label", tone: "neutral" }));
  const add = async (title: string, columnId = todo!.id) => must(await actions.createCard({ boardId: id, columnId, title })).id;

  const card = await add("Review the tickets", done!.id);
  must(await actions.updateCard({ cardId: card, description: "SECRET description", priority: "high", dueDate: "2026-12-03", labelIds: [keep.id, dropped.id] }));
  must(await actions.addItem({ cardId: card, text: "Overdue ones" }));
  must(await actions.addItem({ cardId: card, text: "SECRET removed item" }));
  const [, gone] = await rows<{ id: string }>(sql`select id from ops.card_checklist_items where card_id = ${card} order by rank, created_at`);
  must(await actions.removeItem({ itemId: gone!.id }));
  must(await comments.addComment({ cardId: card, body: "SECRET comment" }));
  must(await actions.setAssignees({ cardId: card, userIds: [person.user.id] }));
  await rows(sql`insert into ops.card_files (card_id, uploaded_by, storage_path, file_name, mime, size_bytes, sha256) values (${card}, ${hr.user.id}, ${`p/${randomUUID()}`}, 'SECRET-file.pdf', 'application/pdf', 10, 'x')`);

  const archived = await add("SECRET archived task");
  must(await actions.archiveCard({ cardId: archived }));
  const fromTicket = await add("SECRET from a ticket");
  // Readable text: this database is shared, and the Support desk's own tests list every ticket
  const t = sealed();
  await rows(sql`insert into ops.support_tickets (id, requester_user_id, employee_id, category, route, subject_enc, body_enc, first_reply_due_at)
    values (${t.id}, ${person.user.id}, ${person.employeeId}, 'other', 'desk', ${t.subject}, ${t.body}, now() + interval '1 day')`);
  await rows(sql`update ops.cards set ticket_id = ${t.id} where id = ${fromTicket}`);
  must(await boards.archiveLabel({ labelId: dropped.id }));
  return id;
}

describe("saving a board as a template", () => {
  it("keeps columns, labels and tasks, and nothing else from the board", async () => {
    const boardId = await busyBoard();
    as(hr.user);
    const preview = await templates.previewTemplateFromBoard({ boardId, keyDate: KEY });
    expect(preview).toEqual({
      ok: true,
      data: {
        summary: { columns: ["To do", "In progress", "Done"], tasks: [{ title: "Review the tickets", dueOffsetDays: 2, checklist: ["Overdue ones"] }] },
        skippedTicketTasks: 1,
        version: expect.any(Number),
      },
    });

    const { id } = must(await templates.saveBoardAsTemplate(await input(boardId)));
    const [row] = await rows<{ content_enc: string }>(sql`select content_enc from ops.board_templates where id = ${id}`);
    expect(row!.content_enc).not.toContain("Review");
    const plain = fieldCrypto().decrypt(row!.content_enc, templateContext(id));
    expect(plain).not.toContain("SECRET");
    expect(plain).not.toContain(person.user.id);
    expect(JSON.parse(plain)).toMatchObject({ labels: [{ name: "Checks", tone: "info" }], cards: [{ title: "Review the tickets", column: 0, labels: [0], priority: "high", dueOffsetDays: 2, checklist: ["Overdue ones"] }] });

    const [audit] = await audits(id, "projects.template_create");
    expect(audit!.metadata).toMatchObject({ boardId, tasks: 1 });
    for (const text of ["Review", "Monthly", "Template "]) expect(JSON.stringify(audit)).not.toContain(text);
  });

  it("refuses when the board changed after the list was shown, so nothing unseen is published", async () => {
    const boardId = await busyBoard();
    as(hr.user);
    const preview = must(await templates.previewTemplateFromBoard({ boardId, keyDate: KEY }));
    const name = templateName();
    const wanted = { boardId, name, description: "", dateLabel: "First day", keyDate: KEY, version: preview.version };
    as(lead.user);
    const [todo] = await columnsOf(boardId);
    must(await actions.createCard({ boardId, columnId: todo!.id, title: "Added after the preview" }));
    as(hr.user);
    expect(await templates.saveBoardAsTemplate(wanted)).toEqual({ ok: false, error: "The board changed. Check the list again, then save." });
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from ops.board_templates where name = ${name}`))[0]!.n).toBe(0);
    const again = must(await templates.previewTemplateFromBoard({ boardId, keyDate: KEY }));
    expect(again.summary.tasks.map((t) => t.title)).toContain("Added after the preview");
    must(await templates.saveBoardAsTemplate({ ...wanted, version: again.version }));
  });

  it("needs HR or Super Admin who is on the board", async () => {
    const boardId = await busyBoard();
    const otherHr = await staff("tphr2", "hr_admin");
    as(otherHr.user);
    expect(await templates.saveBoardAsTemplate(await input(boardId))).toEqual(refused);
    expect(await templates.previewTemplateFromBoard({ boardId, keyDate: KEY })).toEqual(refused);
    as(lead.user);
    expect(await templates.saveBoardAsTemplate(await input(boardId))).toEqual(refused);
    expect(await templates.previewTemplateFromBoard({ boardId, keyDate: KEY })).toEqual(refused);
  });

  it("refuses a taken name, built-in names included, and says why a board cannot be saved", async () => {
    const boardId = await busyBoard();
    as(hr.user);
    const name = templateName();
    must(await templates.saveBoardAsTemplate(await input(boardId, name)));
    const taken = { ok: false, error: "There is already a template with that name." };
    expect(await templates.saveBoardAsTemplate(await input(boardId, name.toUpperCase()))).toEqual(taken);
    expect(await templates.saveBoardAsTemplate(await input(boardId, "offboarding"))).toEqual(taken);
    expect(await templates.saveBoardAsTemplate({ ...(await input(boardId)), keyDate: "2029-12-01" })).toEqual({ ok: false, error: "A due date is more than two years from the key date." });
  });
});

describe("using and managing templates", () => {
  it("lists built-ins then saved ones to staff, and leaves out one that cannot be read", async () => {
    const boardId = await busyBoard();
    as(hr.user);
    const name = templateName();
    const { id } = must(await templates.saveBoardAsTemplate(await input(boardId, name)));
    const broken = randomUUID();
    await rows(sql`insert into ops.board_templates (id, name, description, date_label, content_enc, created_by) values (${broken}, ${templateName()}, '', 'Day', 'not sealed', ${hr.user.id})`);

    as(lead.user);
    const list = await queries.listTemplates();
    expect(list.map((t) => t.name)).toEqual([...BUILTIN_TEMPLATES.map((t) => t.name), name]);
    expect(list.at(-1)).toMatchObject({ id, builtin: false, dateLabel: "First day", columns: ["To do", "In progress", "Done"] });
    await expect(templateContent(db, broken)).rejects.toThrow("That template is not available.");
    // New board shows how many checklist items a task has, never their words
    expect(list.at(-1)!.tasks).toEqual([{ title: "Review the tickets", dueOffsetDays: 2, checklistItems: 1 }]);
    expect(JSON.stringify(list)).not.toContain("Overdue ones");
    expect(JSON.stringify(list)).not.toContain("shared tools");
    await expect(queries.listManagedTemplates({ archived: false })).rejects.toMatchObject(forbidden);
    as(person.user);
    await expect(queries.listTemplates()).rejects.toMatchObject(forbidden);
  });

  it("renames, archives and restores a saved template, never a built-in one", async () => {
    const boardId = await busyBoard();
    as(hr.user);
    const name = templateName();
    const { id } = must(await templates.saveBoardAsTemplate(await input(boardId, name)));
    const renamed = templateName();
    must(await templates.updateTemplate({ templateId: id, name: renamed, description: "New words.", dateLabel: "Go-live day" }));
    expect((await queries.listManagedTemplates({ archived: false })).find((t) => t.id === id)).toMatchObject({ name: renamed, description: "New words.", dateLabel: "Go-live day" });

    must(await templates.archiveTemplate({ templateId: id }));
    expect((await queries.listTemplates()).some((t) => t.id === id)).toBe(false);
    expect((await queries.listManagedTemplates({ archived: true })).some((t) => t.id === id)).toBe(true);
    expect(await templates.updateTemplate({ templateId: id, name: templateName(), description: "", dateLabel: "Day" })).toEqual({ ok: false, error: "That template is archived." });

    must(await templates.saveBoardAsTemplate(await input(boardId, renamed)));
    expect(await templates.restoreTemplate({ templateId: id })).toEqual({ ok: false, error: "There is already a template with that name." });

    for (const action of ["projects.template_update", "projects.template_archive"]) expect(await audits(id, action)).toHaveLength(1);
    expect(JSON.stringify(await audits(id, "projects.template_update"))).not.toContain("New words");
    expect(await templates.archiveTemplate({ templateId: "builtin:offboarding" })).toEqual({ ok: false, error: "That template is built in and cannot be changed." });
  });

  it("holds 50 saved templates at most", async () => {
    const boardId = await busyBoard();
    for (let i = 0; i < 50; i++) await rows(sql`insert into ops.board_templates (name, description, date_label, content_enc, created_by) values (${templateName()}, '', 'Day', 'sealed', ${hr.user.id})`);
    as(hr.user);
    expect(await templates.saveBoardAsTemplate(await input(boardId))).toEqual({ ok: false, error: "There are 50 templates already. Archive one first." });
  });
});
