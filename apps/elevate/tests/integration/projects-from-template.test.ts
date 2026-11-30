import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { boardName, columnsOf, staff, va, type Person, type TestUser } from "./projects-helpers";
import { rows } from "./support-desk-helpers";

// A new board made from a template, on a real database.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.42" }) }));

const boards = await import("@/modules/projects/board-actions");
const queries = await import("@/modules/projects/card-queries");
const { BUILTIN_TEMPLATES } = await import("@/modules/projects/builtin-templates");
const { dueFromOffset } = await import("@/modules/projects/templates");
const { templateContext } = await import("@/modules/projects/service");
const { fieldCrypto } = await import("@/lib/crypto");

const as = (u: TestUser) => {
  current.user = u;
};
const must = <T>(result: { ok: true; data: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error);
  return result.data;
};
const unavailable = { ok: false, error: "That template is not available." };
const KEY = "2028-03-01";

let owner: Person;
beforeAll(async () => {
  owner = await staff("ptowner");
});

const cardsOf = (boardId: string) =>
  rows<{ id: string; title: string; due_date: string | null; column_name: string; priority: string; completed_at: Date | null }>(sql`
    select c.id, c.title, c.due_date::text as due_date, k.name as column_name, c.priority, c.completed_at
    from ops.cards c join ops.board_columns k on k.id = c.column_id where c.board_id = ${boardId} order by k.rank, c.rank, c.id`);
const count = async (q: ReturnType<typeof sql>) => (await rows<{ n: number }>(q))[0].n;
const boardsNamed = (name: string) => count(sql`select count(*)::int as n from ops.boards where name = ${name}`);

async function fromTemplate(id: string, name = boardName()) {
  as(owner.user);
  return { name, result: await boards.createBoard({ name, description: "", template: { id, keyDate: KEY } }) };
}

describe("a board from a template", () => {
  it.each(BUILTIN_TEMPLATES.map((t) => [t.name, t] as const))("makes %s with its columns, labels, tasks and due dates", async (_, template) => {
    const { id } = must((await fromTemplate(template.id)).result);
    expect((await columnsOf(id)).map((c) => [c.name, c.is_done])).toEqual(template.content.columns.map((c) => [c.name, c.isDone]));
    const labels = await rows<{ name: string; tone: string }>(sql`select name, tone from ops.board_labels where board_id = ${id}`);
    expect(labels).toHaveLength(template.content.labels.length);
    const made = await cardsOf(id);
    expect(made.map((c) => [c.title, c.due_date, c.priority, c.completed_at])).toEqual(template.content.cards.map((c) => [c.title, dueFromOffset(KEY, c.dueOffsetDays), c.priority, null]));
    for (const [i, card] of made.entries()) {
      const wanted = template.content.cards[i]!;
      const seen = await queries.getCard(card.id);
      expect(seen.items.map((item) => item.text)).toEqual(wanted.checklist);
      expect(seen).toMatchObject({ assignees: [], watching: true });
      expect("labelIds" in seen && seen.boardLabels.filter((l) => seen.labelIds.includes(l.id)).map((l) => l.name)).toEqual(wanted.labels.map((l) => template.content.labels[l]!.name));
    }
    expect(await count(sql`select count(*)::int as n from ops.card_events e join ops.cards c on c.id = e.card_id where c.board_id = ${id} and e.kind = 'created'`)).toBe(made.length);
  });

  it("encrypts checklist text, notifies nobody and keeps names out of the audit log", async () => {
    const before = await count(sql`select count(*)::int as n from ops.notifications`);
    const { name, result } = await fromTemplate("builtin:offboarding");
    const { id } = must(result);
    const items = await rows<{ text_enc: string }>(sql`select i.text_enc from ops.card_checklist_items i join ops.cards c on c.id = i.card_id where c.board_id = ${id}`);
    expect(items.length).toBeGreaterThan(0);
    expect(JSON.stringify(items)).not.toContain("shared tools");
    expect(await count(sql`select count(*)::int as n from ops.notifications`)).toBe(before);
    const audit = await rows<{ metadata: unknown }>(sql`select metadata, before, after from ops.audit_log where target_id = ${id} and action = 'projects.board_create'`);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.metadata).toMatchObject({ templateId: "builtin:offboarding", tasks: 8 });
    for (const text of [name, "exit interview", "equipment"]) expect(JSON.stringify(audit)).not.toContain(text);
  });

  it("works from a saved template, and makes nothing from an archived, unknown or unreadable one", async () => {
    const content = { version: 1, columns: [{ name: "Queue", isDone: false }], labels: [], cards: [{ title: "Only task", column: 0, labels: [], priority: "high", dueOffsetDays: null, checklist: [] }] };
    const save = async (sealed: (id: string) => string, archived = false) => {
      const id = randomUUID();
      await rows(sql`insert into ops.board_templates (id, name, description, date_label, content_enc, created_by, archived_at)
        values (${id}, ${`Saved ${id}`}, '', 'Day', ${sealed(id)}, ${owner.user.id}, ${archived ? sql`now()` : sql`null`})`);
      return id;
    };
    const good = await save((id) => fieldCrypto().encrypt(JSON.stringify(content), templateContext(id)));
    const { id } = must((await fromTemplate(good)).result);
    expect((await columnsOf(id)).map((c) => c.name)).toEqual(["Queue"]);
    expect((await cardsOf(id)).map((c) => [c.title, c.priority, c.due_date])).toEqual([["Only task", "high", null]]);

    const archived = await save((t) => fieldCrypto().encrypt(JSON.stringify(content), templateContext(t)), true);
    const wrongShape = await save((t) => fieldCrypto().encrypt(JSON.stringify({ version: 2 }), templateContext(t)));
    const notSealed = await save(() => "not a sealed value");
    for (const bad of [archived, wrongShape, notSealed, randomUUID()]) {
      const { name, result } = await fromTemplate(bad);
      expect(result).toEqual(unavailable);
      expect(await boardsNamed(name)).toBe(0);
    }
  });

  it("refuses a contractor/VA and leaves a blank board as it was", async () => {
    const person = await va("ptva");
    as(person.user);
    expect(await boards.createBoard({ name: boardName(), description: "", template: { id: "builtin:offboarding", keyDate: KEY } })).toEqual({ ok: false, error: "You do not have access to do that." });
    as(owner.user);
    const { id } = must(await boards.createBoard({ name: boardName(), description: "" }));
    expect((await columnsOf(id)).map((c) => c.name)).toEqual(["To do", "In progress", "Done"]);
    expect(await cardsOf(id)).toEqual([]);
    const name = boardName();
    must(await boards.updateBoard({ boardId: id, name, description: "", template: { id: "builtin:offboarding", keyDate: KEY } }));
    expect(await cardsOf(id)).toEqual([]);
  });
});
