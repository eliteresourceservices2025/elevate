"use server";

import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { ForbiddenError, authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { fieldCrypto } from "@/lib/crypto";
import { db } from "@/lib/db";
import { ActionFailure, fail, runAction, type ActionResult } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import { tell, watch } from "./notices";
import { MAX_ITEMS, evenRanks, rankBetween } from "./rules";
import { boardColumns, boardLabels, boardMembers, cardAssignees, cardChecklistItems, cardLabels, cards } from "./schema";
import {
  ARCHIVED_CARD,
  activePersonIds,
  assertLive,
  boardAccess,
  cardAccess,
  cardEvent,
  cardForWrite,
  columnOnBoard,
  descriptionContext,
  endRank,
  insertCard,
  itemContext,
  staffIds,
  touchCard,
  type Tx,
} from "./service";
import { resolvableTicket, ticketOwner } from "./ticket-link";
import { orderedDates } from "./timeline";
import { addItemSchema, assigneesSchema, cardRefSchema, createCardSchema, itemRefSchema, moveCardSchema, tickItemSchema, updateCardSchema } from "./validators";

// Cards. Staff changes need an owner or editor of the board; ticking a checklist item is also open to the card's assignee. Descriptions
// and checklist text are encrypted; history and audit rows hold ids, dates and slugs only.

const first = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? "Check the form and try again.";
const CHANGED = "The board changed. Try again.";
type Actor = Awaited<ReturnType<typeof requireUser>>;

function refresh(boardId?: string) {
  revalidatePath("/tasks");
  revalidatePath("/projects");
  if (boardId) revalidatePath(`/projects/${boardId}`);
}

const audit = (tx: Tx, actor: Actor, action: string, cardId: string, metadata?: Record<string, unknown>) =>
  writeAudit({ actor, action: `projects.${action}`, targetType: "project_card", targetId: cardId, metadata }, tx);

export async function createCard(input: unknown): Promise<ActionResult<{ id: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = createCardSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { boardId, columnId, title } = parsed.data;
    const id = await db.transaction(async (tx) => {
      const { board, role } = await boardAccess(tx, actor, boardId, { lock: true });
      if (role === "viewer") throw new ForbiddenError("projects.use");
      assertLive(board);
      return insertCard(tx, actor, { boardId, columnId, title });
    });
    refresh(boardId);
    return { ok: true, data: { id } };
  });
}

export async function updateCard(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = updateCardSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { cardId, title, description, priority, startDate, dueDate, labelIds } = parsed.data;
    const boardId = await db.transaction(async (tx) => {
      const { card } = await cardForWrite(tx, actor, cardId, "edit_card");
      const set: Partial<typeof cards.$inferInsert> = {};
      const changed: { kind: string; from?: string | null; to?: string | null }[] = [];
      if (title !== undefined && title !== card.title) {
        set.title = title;
        changed.push({ kind: "title" });
      }
      if (description !== undefined) {
        const was = card.descriptionEnc ? fieldCrypto().decrypt(card.descriptionEnc, descriptionContext(cardId)) : "";
        if (description !== was) {
          set.descriptionEnc = description ? fieldCrypto().encrypt(description, descriptionContext(cardId)) : null;
          changed.push({ kind: "description" });
        }
      }
      if (priority && priority !== card.priority) {
        set.priority = priority;
        changed.push({ kind: "priority", from: card.priority, to: priority });
      }
      // A start date is never after the due date: moving one past the other moves both.
      const dates = orderedDates(card, { startDate, dueDate });
      if (!dates.ok) throw new ActionFailure(dates.error);
      if (dates.startDate !== card.startDate) {
        set.startDate = dates.startDate;
        changed.push({ kind: "start_date", from: card.startDate, to: dates.startDate });
      }
      if (dates.dueDate !== card.dueDate) {
        set.dueDate = dates.dueDate;
        changed.push({ kind: "due_date", from: card.dueDate, to: dates.dueDate });
      }
      if (labelIds !== undefined) {
        const wanted = [...new Set(labelIds)].sort();
        const have = (await tx.select({ id: cardLabels.labelId }).from(cardLabels).where(eq(cardLabels.cardId, cardId))).map((r) => r.id).sort();
        if (wanted.join() !== have.join()) {
          if (wanted.length > 0) {
            const known = await tx.select({ id: boardLabels.id }).from(boardLabels).where(and(inArray(boardLabels.id, wanted), eq(boardLabels.boardId, card.boardId), isNull(boardLabels.archivedAt)));
            // A label archived after it was put on the card stays on it.
            if (wanted.some((l) => !have.includes(l) && !known.some((k) => k.id === l))) throw new ActionFailure("That label is not on this board.");
          }
          await tx.delete(cardLabels).where(eq(cardLabels.cardId, cardId));
          if (wanted.length > 0) await tx.insert(cardLabels).values(wanted.map((labelId) => ({ cardId, labelId })));
          changed.push({ kind: "labels" });
        }
      }
      if (changed.length === 0) return card.boardId;
      if (Object.keys(set).length > 0) await tx.update(cards).set(set).where(eq(cards.id, cardId));
      for (const c of changed) await cardEvent(tx, cardId, actor.id, c.kind, c.from ?? null, c.to ?? null);
      await audit(tx, actor, "card_update", cardId, { changed: changed.map((c) => c.kind) });
      await touchCard(tx, card);
      return card.boardId;
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

/** Puts a card in a column, before another card or at the end. A done column marks it done. */
export async function moveCard(input: unknown): Promise<ActionResult<{ resolveTicketId: string | null }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = moveCardSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { cardId, columnId, beforeCardId } = parsed.data;
    let resolveTicketId: string | null = null;
    const boardId = await db.transaction(async (tx) => {
      const { card } = await cardForWrite(tx, actor, cardId, "edit_card");
      const column = await columnOnBoard(tx, card.boardId, columnId);
      if (beforeCardId === cardId) return card.boardId;
      const others = await tx
        .select({ id: cards.id, rank: cards.rank })
        .from(cards)
        .where(and(eq(cards.columnId, columnId), isNull(cards.archivedAt), ne(cards.id, cardId)))
        .orderBy(asc(cards.rank), asc(cards.id))
        .for("update");
      const at = beforeCardId ? others.findIndex((c) => c.id === beforeCardId) : others.length;
      if (at < 0) throw new ActionFailure(CHANGED);
      let rank = rankBetween(others[at - 1]?.rank ?? null, others[at]?.rank ?? null);
      if (!rank) {
        // No room between the neighbours (two cards share a rank): renumber the whole column.
        const order = [...others.slice(0, at).map((c) => c.id), cardId, ...others.slice(at).map((c) => c.id)];
        const fresh = evenRanks(order.length);
        for (const [i, id] of order.entries()) if (id !== cardId) await tx.update(cards).set({ rank: fresh[i] }).where(eq(cards.id, id));
        rank = fresh[at];
      }
      await tx.update(cards).set({ columnId, rank, completedAt: column.isDone ? (card.completedAt ?? new Date()) : null }).where(eq(cards.id, cardId));
      if (columnId === card.columnId) await cardEvent(tx, cardId, actor.id, "order");
      else await cardEvent(tx, cardId, actor.id, "column", card.columnId, columnId);
      if (column.isDone && !card.completedAt && card.ticketId) resolveTicketId = await resolvableTicket(tx, actor, card.ticketId);
      await audit(tx, actor, "card_move", cardId, { columnId });
      await touchCard(tx, card);
      return card.boardId;
    });
    refresh(boardId);
    return { ok: true, data: { resolveTicketId } };
  });
}

/** Who is on the card. Staff must be members of the board; anyone else (a contractor/VA) gets the card-only view. */
export async function setAssignees(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = assigneesSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { cardId } = parsed.data;
    const userIds = [...new Set(parsed.data.userIds)];
    const boardId = await db.transaction(async (tx) => {
      const { card } = await cardForWrite(tx, actor, cardId, "edit_card");
      const have = (await tx.select({ id: cardAssignees.userId }).from(cardAssignees).where(eq(cardAssignees.cardId, cardId))).map((r) => r.id);
      const added = userIds.filter((id) => !have.includes(id));
      const removed = have.filter((id) => !userIds.includes(id));
      if (added.length === 0 && removed.length === 0) return card.boardId;
      if (added.length > 0) {
        if (card.ticketId && added.includes((await ticketOwner(tx, card.ticketId))?.requesterUserId ?? "")) throw new ActionFailure("The person who sent the ticket cannot be assigned to its task.");
        const members = (await tx.select({ id: boardMembers.userId }).from(boardMembers).where(and(eq(boardMembers.boardId, card.boardId), inArray(boardMembers.userId, added)))).map((r) => r.id);
        const active = await activePersonIds(tx, added);
        const staff = await staffIds(tx, added);
        for (const id of added) {
          if (!active.has(id) || (members.includes(id) && !staff.has(id))) throw new ActionFailure("That person cannot be assigned.");
          if (!members.includes(id) && staff.has(id)) throw new ActionFailure("Add them to the board first.");
        }
        await tx.insert(cardAssignees).values(added.map((userId) => ({ cardId, userId })));
      }
      if (removed.length > 0) await tx.delete(cardAssignees).where(and(eq(cardAssignees.cardId, cardId), inArray(cardAssignees.userId, removed)));
      await watch(tx, cardId, added);
      await tell(tx, card, added.filter((id) => id !== actor.id), "assigned");
      for (const id of added) await cardEvent(tx, cardId, actor.id, "assigned", null, id);
      for (const id of removed) await cardEvent(tx, cardId, actor.id, "unassigned", id, null);
      await audit(tx, actor, "card_assign", cardId, { added, removed });
      await touchCard(tx, card);
      return card.boardId;
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

export async function addItem(input: unknown): Promise<ActionResult<{ id: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = addItemSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { cardId, text } = parsed.data;
    const id = randomUUID();
    const boardId = await db.transaction(async (tx) => {
      const { card } = await cardForWrite(tx, actor, cardId, "edit_card");
      const live = and(eq(cardChecklistItems.cardId, cardId), isNull(cardChecklistItems.removedAt));
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(cardChecklistItems).where(live);
      if (n >= MAX_ITEMS) throw new ActionFailure(`A checklist has ${MAX_ITEMS} items at most.`);
      const [last] = await tx.select({ rank: cardChecklistItems.rank }).from(cardChecklistItems).where(live).orderBy(desc(cardChecklistItems.rank)).limit(1);
      await tx.insert(cardChecklistItems).values({ id, cardId, textEnc: fieldCrypto().encrypt(text, itemContext(id)), rank: rankBetween(last?.rank ?? null, null) ?? evenRanks(1)[0] });
      await cardEvent(tx, cardId, actor.id, "item_added", null, id);
      await audit(tx, actor, "item_add", cardId, { itemId: id });
      await touchCard(tx, card);
      return card.boardId;
    });
    refresh(boardId);
    return { ok: true, data: { id } };
  });
}

/** The card of a checklist item, locked for a write. A missing item reads the same as a card you may not see. */
async function itemForWrite(tx: Tx, actor: Actor, itemId: string, doing: "edit_card" | "tick") {
  const [item] = await tx.select({ cardId: cardChecklistItems.cardId }).from(cardChecklistItems).where(eq(cardChecklistItems.id, itemId)).limit(1);
  if (!item) throw new ForbiddenError("projects.use");
  const { card } = await cardForWrite(tx, actor, item.cardId, doing);
  const [fresh] = await tx.select().from(cardChecklistItems).where(eq(cardChecklistItems.id, itemId)).for("update");
  if (fresh.removedAt) throw new ActionFailure("That item was removed.");
  return { card, item: fresh };
}

export async function tickItem(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    // The card's assignee may tick too; the card check below decides who.
    await authorize(actor, "projects.my_tasks", { ownerUserId: actor.id });
    const parsed = tickItemSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { itemId, done } = parsed.data;
    const boardId = await db.transaction(async (tx) => {
      const { card, item } = await itemForWrite(tx, actor, itemId, "tick");
      if (Boolean(item.doneAt) === done) return card.boardId;
      await tx.update(cardChecklistItems).set({ doneAt: done ? new Date() : null, doneBy: done ? actor.id : null }).where(eq(cardChecklistItems.id, itemId));
      await cardEvent(tx, card.id, actor.id, done ? "item_done" : "item_reopened", null, itemId);
      await audit(tx, actor, "item_tick", card.id, { itemId, done });
      await touchCard(tx, card);
      return card.boardId;
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

export async function removeItem(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = itemRefSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { itemId } = parsed.data;
    const boardId = await db.transaction(async (tx) => {
      const { card } = await itemForWrite(tx, actor, itemId, "edit_card");
      await tx.update(cardChecklistItems).set({ removedAt: new Date() }).where(eq(cardChecklistItems.id, itemId));
      await cardEvent(tx, card.id, actor.id, "item_removed", itemId, null);
      await audit(tx, actor, "item_remove", card.id, { itemId });
      await touchCard(tx, card);
      return card.boardId;
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

export async function archiveCard(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = cardRefSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { cardId } = parsed.data;
    const boardId = await db.transaction(async (tx) => {
      const { card } = await cardForWrite(tx, actor, cardId, "edit_card");
      await tx.update(cards).set({ archivedAt: new Date() }).where(eq(cards.id, cardId));
      await cardEvent(tx, cardId, actor.id, "archived");
      await audit(tx, actor, "card_archive", cardId);
      await touchCard(tx, card);
      return card.boardId;
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

/** Brings a card back, to the first column if its own was removed meanwhile. */
export async function restoreCard(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = cardRefSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { cardId } = parsed.data;
    const boardId = await db.transaction(async (tx) => {
      // A ticket's task: hold the ticket first, as making one does, so the two cannot both succeed. A card's ticket never changes.
      const [linked] = await tx.select({ ticketId: cards.ticketId }).from(cards).where(eq(cards.id, cardId)).limit(1);
      if (linked?.ticketId) await ticketOwner(tx, linked.ticketId, true);
      const { card, board, access } = await cardAccess(tx, actor, cardId, { lock: true });
      if (access !== "owner" && access !== "editor") throw new ForbiddenError("projects.use");
      assertLive(board);
      if (!card.archivedAt) return card.boardId;
      if (card.ticketId) {
        const [live] = await tx.select({ id: cards.id }).from(cards).where(and(eq(cards.ticketId, card.ticketId), isNull(cards.archivedAt))).limit(1);
        if (live) throw new ActionFailure("The ticket has another task now.");
      }
      const columns = await tx.select().from(boardColumns).where(and(eq(boardColumns.boardId, card.boardId), isNull(boardColumns.archivedAt))).orderBy(asc(boardColumns.rank), asc(boardColumns.id));
      const column = columns.find((c) => c.id === card.columnId) ?? columns[0];
      if (!column) throw new ActionFailure(ARCHIVED_CARD);
      await tx.update(cards).set({ archivedAt: null, columnId: column.id, rank: await endRank(tx, column.id), completedAt: column.isDone ? (card.completedAt ?? new Date()) : null }).where(eq(cards.id, cardId));
      await cardEvent(tx, cardId, actor.id, "restored", null, column.id);
      await audit(tx, actor, "card_restore", cardId);
      await touchCard(tx, card);
      return card.boardId;
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}
