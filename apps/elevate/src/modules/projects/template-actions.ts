"use server";

import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { fieldCrypto } from "@/lib/crypto";
import { db } from "@/lib/db";
import { ActionFailure, fail, runAction, type ActionResult } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import { BUILTIN_TEMPLATES } from "./builtin-templates";
import { MAX_TEMPLATES, type LabelTone, type Priority } from "./rules";
import { boardColumns, boardLabels, boardTemplates, cardChecklistItems, cardLabels, cards } from "./schema";
import { TEMPLATE_UNAVAILABLE, boardAccess, itemContext, templateContext, type Executor, type Tx } from "./service";
import { contentFromBoard, type BoardSnapshot, type TemplateContent } from "./templates";
import { previewTemplateSchema, saveTemplateSchema, templateIdSchema, updateTemplateSchema } from "./validators";

// Saving a board as a template and managing saved templates (HR and Super Admin). A template is read by everyone who can make a board, so
// only a board's own member can save it, and only titles, checklists and the like are copied (templates.ts, contentFromBoard). Audit rows
// carry ids and counts, never a name or a title.

const first = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? "Check the form and try again.";
const NAME_TAKEN = "There is already a template with that name.";
const BUILT_IN = "That template is built in and cannot be changed.";
const CHANGED = "The board changed. Check the list again, then save.";
type Actor = Awaited<ReturnType<typeof requireUser>>;

function refresh() {
  revalidatePath("/projects");
  revalidatePath("/settings/board-templates");
}

const audit = (tx: Tx, actor: Actor, action: string, templateId: string, metadata?: Record<string, unknown>) =>
  writeAudit({ actor, action: `projects.${action}`, targetType: "project_template", targetId: templateId, metadata }, tx);

/** The live board, as a template reads it: nothing archived or removed, no description, comment, file or person. */
async function snapshotOf(executor: Executor, boardId: string): Promise<BoardSnapshot> {
  const columns = await executor.select().from(boardColumns).where(and(eq(boardColumns.boardId, boardId), isNull(boardColumns.archivedAt))).orderBy(asc(boardColumns.rank), asc(boardColumns.id));
  const labels = await executor.select().from(boardLabels).where(and(eq(boardLabels.boardId, boardId), isNull(boardLabels.archivedAt))).orderBy(asc(boardLabels.name));
  const all = await executor.select().from(cards).where(and(eq(cards.boardId, boardId), isNull(cards.archivedAt))).orderBy(asc(cards.rank), asc(cards.id));
  const ids = all.map((c) => c.id);
  const labelled = ids.length > 0 ? await executor.select().from(cardLabels).where(inArray(cardLabels.cardId, ids)) : [];
  const items =
    ids.length > 0
      ? await executor.select().from(cardChecklistItems).where(and(inArray(cardChecklistItems.cardId, ids), isNull(cardChecklistItems.removedAt))).orderBy(asc(cardChecklistItems.rank), asc(cardChecklistItems.createdAt))
      : [];
  const order = new Map(columns.map((c, i) => [c.id, i]));
  return {
    columns: columns.map((c) => ({ id: c.id, name: c.name, isDone: c.isDone })),
    labels: labels.map((l) => ({ id: l.id, name: l.name, tone: l.tone as LabelTone })),
    // Column by column, keeping each column's order (the sort is stable).
    cards: [...all]
      .sort((a, b) => (order.get(a.columnId) ?? 0) - (order.get(b.columnId) ?? 0))
      .map((card) => ({
        columnId: card.columnId,
        title: card.title,
        priority: card.priority as Priority,
        dueDate: card.dueDate,
        labelIds: labelled.filter((l) => l.cardId === card.id).map((l) => l.labelId),
        fromTicket: card.ticketId !== null,
        // A ticket task is left out whole, so its text is not even opened.
        checklist: card.ticketId ? [] : items.filter((i) => i.cardId === card.id).map((i) => fieldCrypto().decrypt(i.textEnc, itemContext(i.id))),
      })),
  };
}

async function fromBoard(executor: Executor, boardId: string, keyDate: string): Promise<{ content: TemplateContent; skippedTicketTasks: number }> {
  const made = contentFromBoard(await snapshotOf(executor, boardId), keyDate);
  if (!made.ok) throw new ActionFailure(made.error);
  return made;
}

/** One change to the set of templates at a time, so the name and the limit checks hold. */
const lockTemplates = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('ops.board_templates'))`);

/** Refuses a name a built-in or another live template has, and a live template past the limit. `self` is the template being changed. */
async function assertRoom(tx: Tx, name: string, self: string | null) {
  const wanted = name.toLowerCase();
  const live = await tx.select({ id: boardTemplates.id, name: boardTemplates.name }).from(boardTemplates).where(isNull(boardTemplates.archivedAt));
  const others = live.filter((t) => t.id !== self);
  if (BUILTIN_TEMPLATES.some((t) => t.name.toLowerCase() === wanted) || others.some((t) => t.name.toLowerCase() === wanted)) throw new ActionFailure(NAME_TAKEN);
  if (others.length >= MAX_TEMPLATES) throw new ActionFailure(`There are ${MAX_TEMPLATES} templates already. Archive one first.`);
}

export type TemplatePreview = { summary: { columns: string[]; tasks: { title: string; dueOffsetDays: number | null; checklist: string[] }[] }; skippedTicketTasks: number; version: number };

/** What saving this board would put in a template, to show before it is saved. */
export async function previewTemplateFromBoard(input: unknown): Promise<ActionResult<TemplatePreview>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.manage_templates");
    const parsed = previewTemplateSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { boardId, keyDate } = parsed.data;
    // The version is read before the content: a change in between makes the save refuse, never pass.
    const { board } = await boardAccess(db, actor, boardId);
    const { content, skippedTicketTasks } = await fromBoard(db, boardId, keyDate);
    const tasks = content.cards.map(({ title, dueOffsetDays, checklist }) => ({ title, dueOffsetDays, checklist }));
    return { ok: true, data: { summary: { columns: content.columns.map((c) => c.name), tasks }, skippedTicketTasks, version: board.version } };
  });
}

export async function saveBoardAsTemplate(input: unknown): Promise<ActionResult<{ id: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.manage_templates");
    const parsed = saveTemplateSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { boardId, name, description, dateLabel, keyDate, version } = parsed.data;
    const id = randomUUID();
    await db.transaction(async (tx) => {
      // Only what was shown is published: everyone who can make a board reads it.
      const { board } = await boardAccess(tx, actor, boardId, { lock: true });
      if (board.version !== version) throw new ActionFailure(CHANGED);
      await lockTemplates(tx);
      await assertRoom(tx, name, null);
      const { content } = await fromBoard(tx, boardId, keyDate);
      await tx.insert(boardTemplates).values({ id, name, description, dateLabel, contentEnc: fieldCrypto().encrypt(JSON.stringify(content), templateContext(id)), createdBy: actor.id });
      await audit(tx, actor, "template_create", id, { boardId, tasks: content.cards.length });
    });
    refresh();
    return { ok: true, data: { id } };
  });
}

/** The saved template, locked. A built-in one is code and is never changed. */
async function savedTemplate(tx: Tx, templateId: string) {
  if (templateId.startsWith("builtin:")) throw new ActionFailure(BUILT_IN);
  await lockTemplates(tx);
  const [row] = await tx.select().from(boardTemplates).where(eq(boardTemplates.id, templateId)).for("update");
  if (!row) throw new ActionFailure(TEMPLATE_UNAVAILABLE);
  return row;
}

export async function updateTemplate(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.manage_templates");
    const parsed = updateTemplateSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { templateId, name, description, dateLabel } = parsed.data;
    await db.transaction(async (tx) => {
      const row = await savedTemplate(tx, templateId);
      if (row.archivedAt) throw new ActionFailure("That template is archived.");
      await assertRoom(tx, name, row.id);
      await tx.update(boardTemplates).set({ name, description, dateLabel, updatedAt: new Date() }).where(eq(boardTemplates.id, row.id));
      await audit(tx, actor, "template_update", row.id);
    });
    refresh();
    return { ok: true, data: undefined };
  });
}

async function setTemplateArchived(input: unknown, archived: boolean): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.manage_templates");
    const parsed = templateIdSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    await db.transaction(async (tx) => {
      const row = await savedTemplate(tx, parsed.data.templateId);
      if (Boolean(row.archivedAt) === archived) return;
      if (!archived) await assertRoom(tx, row.name, row.id);
      await tx.update(boardTemplates).set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() }).where(eq(boardTemplates.id, row.id));
      await audit(tx, actor, archived ? "template_archive" : "template_restore", row.id);
    });
    refresh();
    return { ok: true, data: undefined };
  });
}

export async function archiveTemplate(input: unknown): Promise<ActionResult> {
  await requireUser();
  return setTemplateArchived(input, true);
}

export async function restoreTemplate(input: unknown): Promise<ActionResult> {
  await requireUser();
  return setTemplateArchived(input, false);
}
