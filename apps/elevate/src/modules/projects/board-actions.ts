"use server";

import { randomUUID } from "node:crypto";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { ForbiddenError, authorize, can, type AuthzUser } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { ActionFailure, fail, runAction, type ActionResult } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import { notify } from "@/modules/notifications/service";
import { DEFAULT_COLUMNS, MAX_COLUMNS, MAX_LABELS, evenRanks, rankBetween, type MemberRole } from "./rules";
import { boardColumns, boardLabels, boardMembers, boards, cards } from "./schema";
import { KEPT_OUT, activeOwnerIds, assertLive, boardAccess, cardEvent, fillBoard, sentTicketOnBoard, staffIds, templateContent, touchBoard, type Board, type Tx } from "./service";
import {
  addColumnSchema,
  addLabelSchema,
  boardRefSchema,
  columnDoneSchema,
  columnRefSchema,
  createBoardSchema,
  labelRefSchema,
  memberRefSchema,
  memberSchema,
  moveColumnSchema,
  renameColumnSchema,
  updateBoardSchema,
  updateLabelSchema,
} from "./validators";

// Boards, members, columns and labels. Every write holds the board row, checks the person is on the board (or may manage every board),
// writes the audit row with ids only and raises the board's version.

const first = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? "Check the form and try again.";
const KEEP_OWNER = "A board needs at least one owner. Make someone else an owner first.";
const ONLY_STAFF = "Only staff can join a board.";

type Actor = Awaited<ReturnType<typeof requireUser>>;

function refresh(boardId?: string) {
  revalidatePath("/projects");
  if (boardId) revalidatePath(`/projects/${boardId}`, "layout");
}

const audit = (tx: Tx, actor: Actor, action: string, boardId: string, metadata?: Record<string, unknown>) =>
  writeAudit({ actor, action: `projects.${action}`, targetType: "project_board", targetId: boardId, metadata }, tx);

/** The board, locked, for a person who may change what is on it. `manage` is members, name and archive: owners only. */
async function forWrite(tx: Tx, actor: AuthzUser, boardId: string, need: "edit" | "manage"): Promise<Board> {
  const { board, role } = await boardAccess(tx, actor, boardId, { lock: true });
  if (role === "viewer" || (need === "manage" && role !== "owner")) throw new ForbiddenError("projects.use");
  return board;
}

/** The board, locked, for its owner or for HR and Super Admin (who need not be members). */
async function forOwnerOrManager(tx: Tx, actor: AuthzUser, boardId: string): Promise<Board> {
  if (!can(actor, "projects.manage_all")) return forWrite(tx, actor, boardId, "manage");
  const [board] = await tx.select().from(boards).where(eq(boards.id, boardId)).for("update");
  if (!board) throw new ForbiddenError("projects.use");
  return board;
}

export async function createBoard(input: unknown): Promise<ActionResult<{ id: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.create_board");
    const parsed = createBoardSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const id = randomUUID();
    await db.transaction(async (tx) => {
      if (!(await staffIds(tx, [actor.id])).has(actor.id)) throw new ForbiddenError("projects.create_board");
      const { template } = parsed.data;
      // Read first: a template that is not available makes no board at all.
      const content = template ? await templateContent(tx, template.id) : null;
      await tx.insert(boards).values({ id, name: parsed.data.name, description: parsed.data.description, createdBy: actor.id });
      await tx.insert(boardMembers).values({ boardId: id, userId: actor.id, role: "owner" });
      if (template && content) await fillBoard(tx, actor, id, content, template.keyDate);
      else {
        const ranks = evenRanks(DEFAULT_COLUMNS.length);
        await tx.insert(boardColumns).values(DEFAULT_COLUMNS.map((c, i) => ({ boardId: id, name: c.name, isDone: c.isDone, rank: ranks[i] })));
      }
      await audit(tx, actor, "board_create", id, template && content ? { templateId: template.id, tasks: content.cards.length } : undefined);
    });
    refresh();
    return { ok: true, data: { id } };
  });
}

export async function updateBoard(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = updateBoardSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { boardId, name, description } = parsed.data;
    await db.transaction(async (tx) => {
      assertLive(await forWrite(tx, actor, boardId, "manage"));
      await tx.update(boards).set({ name, description }).where(eq(boards.id, boardId));
      await touchBoard(tx, boardId);
      await audit(tx, actor, "board_update", boardId);
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

async function setArchived(input: unknown, archived: boolean): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = boardRefSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { boardId } = parsed.data;
    await db.transaction(async (tx) => {
      const board = await forOwnerOrManager(tx, actor, boardId);
      if (Boolean(board.archivedAt) === archived) return;
      await tx.update(boards).set({ archivedAt: archived ? new Date() : null }).where(eq(boards.id, boardId));
      await touchBoard(tx, boardId);
      await audit(tx, actor, archived ? "board_archive" : "board_restore", boardId);
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

export async function archiveBoard(input: unknown): Promise<ActionResult> {
  await requireUser();
  return setArchived(input, true);
}

export async function restoreBoard(input: unknown): Promise<ActionResult> {
  await requireUser();
  return setArchived(input, false);
}

async function memberOf(tx: Tx, boardId: string, userId: string): Promise<MemberRole | null> {
  const [row] = await tx.select({ role: boardMembers.role }).from(boardMembers).where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.userId, userId))).limit(1);
  return (row?.role as MemberRole | undefined) ?? null;
}

/** An owner cannot be demoted or removed unless another owner who can still act remains. */
async function keepAnOwner(tx: Tx, boardId: string, userId: string) {
  if ((await activeOwnerIds(tx, boardId)).every((id) => id === userId)) throw new ActionFailure(KEEP_OWNER);
}

export async function setMember(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = memberSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { boardId, userId, role } = parsed.data;
    await db.transaction(async (tx) => {
      assertLive(await forWrite(tx, actor, boardId, "manage"));
      if (!(await staffIds(tx, [userId])).has(userId)) throw new ActionFailure(ONLY_STAFF);
      const before = await memberOf(tx, boardId, userId);
      if (before === role) return;
      if (!before && (await sentTicketOnBoard(tx, boardId, userId))) throw new ActionFailure(KEPT_OUT);
      if (before === "owner") await keepAnOwner(tx, boardId, userId);
      await tx.insert(boardMembers).values({ boardId, userId, role }).onConflictDoUpdate({ target: [boardMembers.boardId, boardMembers.userId], set: { role } });
      await touchBoard(tx, boardId);
      await audit(tx, actor, "member_set", boardId, { userId, role, was: before });
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

/**
 * Removing a member also takes them off every card on the board, so nothing of the board stays open to them. Owners remove anyone; every
 * member may remove themselves (leave). Allowed on archived boards.
 */
export async function removeMember(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = memberRefSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { boardId, userId } = parsed.data;
    await db.transaction(async (tx) => {
      if (userId === actor.id) await boardAccess(tx, actor, boardId, { lock: true });
      else await forWrite(tx, actor, boardId, "manage");
      const before = await memberOf(tx, boardId, userId);
      if (!before) return;
      if (before === "owner") await keepAnOwner(tx, boardId, userId);
      await tx.delete(boardMembers).where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.userId, userId)));
      for (const table of ["card_assignees", "card_watchers"]) {
        await tx.execute(sql`delete from ops.${sql.identifier(table)} where user_id = ${userId} and card_id in (select id from ops.cards where board_id = ${boardId})`);
      }
      await touchBoard(tx, boardId);
      await audit(tx, actor, "member_remove", boardId, { userId, was: before });
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

/** HR or a Super Admin joins a board to see its cards: audited, and the owners are told. Joining an archived board is allowed (to read it). */
export async function joinBoard(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.manage_all");
    const parsed = boardRefSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { boardId } = parsed.data;
    await db.transaction(async (tx) => {
      await forOwnerOrManager(tx, actor, boardId);
      if (!(await staffIds(tx, [actor.id])).has(actor.id)) throw new ForbiddenError("projects.manage_all");
      if (await memberOf(tx, boardId, actor.id)) throw new ActionFailure("You are already on this board.");
      if (await sentTicketOnBoard(tx, boardId, actor.id)) throw new ActionFailure(KEPT_OUT);
      const owners = await activeOwnerIds(tx, boardId);
      await tx.insert(boardMembers).values({ boardId, userId: actor.id, role: "editor" });
      await touchBoard(tx, boardId);
      await audit(tx, actor, "board_join", boardId);
      await notify(tx, owners.map((userId) => ({ userId, kind: "projects.joined", title: "Someone joined your board", link: `/projects/${boardId}` })));
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

/** Makes one person the owner; the other owners become editors. By an owner, or by HR or a Super Admin. */
export async function transferOwnership(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = memberRefSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { boardId, userId } = parsed.data;
    await db.transaction(async (tx) => {
      assertLive(await forOwnerOrManager(tx, actor, boardId));
      if (!(await staffIds(tx, [userId])).has(userId)) throw new ActionFailure(ONLY_STAFF);
      if (!(await memberOf(tx, boardId, userId)) && (await sentTicketOnBoard(tx, boardId, userId))) throw new ActionFailure(KEPT_OUT);
      const owners = await activeOwnerIds(tx, boardId);
      // Taking a board over yourself is a way in, so the owners hear about it as they do for joining.
      const wayIn = userId === actor.id && !(await memberOf(tx, boardId, actor.id));
      await tx.update(boardMembers).set({ role: "editor" }).where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.role, "owner")));
      await tx.insert(boardMembers).values({ boardId, userId, role: "owner" }).onConflictDoUpdate({ target: [boardMembers.boardId, boardMembers.userId], set: { role: "owner" } });
      await touchBoard(tx, boardId);
      await audit(tx, actor, "board_transfer", boardId, { userId });
      if (wayIn) await notify(tx, owners.map((owner) => ({ userId: owner, kind: "projects.joined", title: "Someone joined your board", link: `/projects/${boardId}` })));
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

const liveColumns = (tx: Tx, boardId: string) =>
  tx.select().from(boardColumns).where(and(eq(boardColumns.boardId, boardId), isNull(boardColumns.archivedAt))).orderBy(asc(boardColumns.rank), asc(boardColumns.id));

/** A column and its board, locked for a write. A missing column reads the same as one you may not see. */
async function columnForWrite(tx: Tx, actor: AuthzUser, columnId: string) {
  const [found] = await tx.select({ boardId: boardColumns.boardId }).from(boardColumns).where(eq(boardColumns.id, columnId)).limit(1);
  if (!found) throw new ForbiddenError("projects.use");
  assertLive(await forWrite(tx, actor, found.boardId, "edit"));
  const column = (await liveColumns(tx, found.boardId)).find((c) => c.id === columnId);
  if (!column) throw new ActionFailure("That column was removed.");
  return column;
}

export async function addColumn(input: unknown): Promise<ActionResult<{ id: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = addColumnSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { boardId, name } = parsed.data;
    const id = randomUUID();
    await db.transaction(async (tx) => {
      assertLive(await forWrite(tx, actor, boardId, "edit"));
      const all = await liveColumns(tx, boardId);
      if (all.length >= MAX_COLUMNS) throw new ActionFailure(`A board has ${MAX_COLUMNS} columns at most.`);
      let rank = rankBetween(all.at(-1)?.rank ?? null, null);
      if (!rank) {
        const fresh = evenRanks(all.length + 1);
        for (const [i, c] of all.entries()) await tx.update(boardColumns).set({ rank: fresh[i] }).where(eq(boardColumns.id, c.id));
        rank = fresh[all.length];
      }
      await tx.insert(boardColumns).values({ id, boardId, name, rank });
      await touchBoard(tx, boardId);
      await audit(tx, actor, "column_add", boardId, { columnId: id });
    });
    refresh();
    return { ok: true, data: { id } };
  });
}

export async function renameColumn(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = renameColumnSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { columnId, name } = parsed.data;
    const boardId = await db.transaction(async (tx) => {
      const column = await columnForWrite(tx, actor, columnId);
      await tx.update(boardColumns).set({ name }).where(eq(boardColumns.id, columnId));
      await touchBoard(tx, column.boardId);
      await audit(tx, actor, "column_rename", column.boardId, { columnId });
      return column.boardId;
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

/** Puts a column before another one, or at the end. */
export async function moveColumn(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = moveColumnSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { columnId, beforeColumnId } = parsed.data;
    const boardId = await db.transaction(async (tx) => {
      const column = await columnForWrite(tx, actor, columnId);
      if (beforeColumnId === columnId) return column.boardId;
      const others = (await liveColumns(tx, column.boardId)).filter((c) => c.id !== columnId);
      const at = beforeColumnId ? others.findIndex((c) => c.id === beforeColumnId) : others.length;
      if (at < 0) throw new ActionFailure("The board changed. Try again.");
      const rank = rankBetween(others[at - 1]?.rank ?? null, others[at]?.rank ?? null);
      if (rank) {
        await tx.update(boardColumns).set({ rank }).where(eq(boardColumns.id, columnId));
      } else {
        const order = [...others.slice(0, at), column, ...others.slice(at)];
        const fresh = evenRanks(order.length);
        for (const [i, c] of order.entries()) await tx.update(boardColumns).set({ rank: fresh[i] }).where(eq(boardColumns.id, c.id));
      }
      await touchBoard(tx, column.boardId);
      await audit(tx, actor, "column_move", column.boardId, { columnId });
      return column.boardId;
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

export async function setColumnDone(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = columnDoneSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { columnId, isDone } = parsed.data;
    const boardId = await db.transaction(async (tx) => {
      const column = await columnForWrite(tx, actor, columnId);
      if (column.isDone === isDone) return column.boardId;
      await tx.update(boardColumns).set({ isDone }).where(eq(boardColumns.id, columnId));
      const changed = await tx
        .update(cards)
        .set({ completedAt: isDone ? new Date() : null })
        .where(and(eq(cards.columnId, columnId), isNull(cards.archivedAt), isDone ? isNull(cards.completedAt) : isNotNull(cards.completedAt)))
        .returning({ id: cards.id });
      for (const card of changed) await cardEvent(tx, card.id, actor.id, isDone ? "completed" : "reopened");
      await touchBoard(tx, column.boardId);
      await audit(tx, actor, "column_done", column.boardId, { columnId, isDone });
      return column.boardId;
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

/** Archives an empty column. A board always keeps one. */
export async function archiveColumn(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = columnRefSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { columnId } = parsed.data;
    const boardId = await db.transaction(async (tx) => {
      const column = await columnForWrite(tx, actor, columnId);
      if ((await liveColumns(tx, column.boardId)).length <= 1) throw new ActionFailure("A board needs at least one column.");
      const [card] = await tx.select({ id: cards.id }).from(cards).where(and(eq(cards.columnId, columnId), isNull(cards.archivedAt))).limit(1);
      if (card) throw new ActionFailure("Move or archive the cards in this column first.");
      await tx.update(boardColumns).set({ archivedAt: new Date() }).where(eq(boardColumns.id, columnId));
      await touchBoard(tx, column.boardId);
      await audit(tx, actor, "column_archive", column.boardId, { columnId });
      return column.boardId;
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

export async function addLabel(input: unknown): Promise<ActionResult<{ id: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = addLabelSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { boardId, name, tone } = parsed.data;
    const id = randomUUID();
    await db.transaction(async (tx) => {
      assertLive(await forWrite(tx, actor, boardId, "edit"));
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(boardLabels).where(and(eq(boardLabels.boardId, boardId), isNull(boardLabels.archivedAt)));
      if (n >= MAX_LABELS) throw new ActionFailure(`A board has ${MAX_LABELS} labels at most.`);
      await tx.insert(boardLabels).values({ id, boardId, name, tone });
      await touchBoard(tx, boardId);
      await audit(tx, actor, "label_add", boardId, { labelId: id });
    });
    refresh(boardId);
    return { ok: true, data: { id } };
  });
}

async function labelForWrite(tx: Tx, actor: AuthzUser, labelId: string) {
  const [label] = await tx.select().from(boardLabels).where(eq(boardLabels.id, labelId)).limit(1);
  if (!label) throw new ForbiddenError("projects.use");
  assertLive(await forWrite(tx, actor, label.boardId, "edit"));
  if (label.archivedAt) throw new ActionFailure("That label was removed.");
  return label;
}

export async function updateLabel(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = updateLabelSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { labelId, name, tone } = parsed.data;
    const boardId = await db.transaction(async (tx) => {
      const label = await labelForWrite(tx, actor, labelId);
      await tx.update(boardLabels).set({ name, tone }).where(eq(boardLabels.id, labelId));
      await touchBoard(tx, label.boardId);
      await audit(tx, actor, "label_update", label.boardId, { labelId });
      return label.boardId;
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

export async function archiveLabel(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = labelRefSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { labelId } = parsed.data;
    const boardId = await db.transaction(async (tx) => {
      const label = await labelForWrite(tx, actor, labelId);
      await tx.update(boardLabels).set({ archivedAt: new Date() }).where(eq(boardLabels.id, labelId));
      await touchBoard(tx, label.boardId);
      await audit(tx, actor, "label_archive", label.boardId, { labelId });
      return label.boardId;
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

/** What an open board screen asks every few seconds: has anything changed? */
export async function pollBoard(input: unknown): Promise<ActionResult<{ version: number }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = boardRefSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { board } = await boardAccess(db, actor, parsed.data.boardId);
    return { ok: true, data: { version: board.version } };
  });
}
