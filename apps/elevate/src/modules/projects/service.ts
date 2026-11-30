import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { ForbiddenError, can, type AuthzUser } from "@/lib/authz";
import { fieldCrypto } from "@/lib/crypto";
import { db } from "@/lib/db";
import { ActionFailure } from "@/lib/run-action";
import { DEFAULT_TIMEZONE, formatInZone } from "@/lib/time";
import { prefsFor } from "@/modules/attendance/service";
import { writeAudit } from "@/modules/audit/write";
import { userRoles, users } from "@/modules/core/schema";
import { employees } from "@/modules/people/schema";
import { supportTickets } from "@/modules/support/schema";
import { namesOf } from "@/modules/support/ticket-service";
import { BUILTIN_TEMPLATES } from "./builtin-templates";
import { STAFF_ROLES, evenRanks, rankBetween, allows, type Access, type Doing, type MemberRole } from "./rules";
import { boardColumns, boardLabels, boardMembers, boardTemplates, boards, cardAssignees, cardChecklistItems, cardEvents, cardLabels, cardWatchers, cards } from "./schema";
import { dueFromOffset, templateContentSchema, type TemplateContent } from "./templates";

// The gates and shared steps of boards. Server-only (not actions): callers run requireUser() and authorize() first.

export type Executor = Pick<typeof db, "select" | "selectDistinct" | "execute" | "insert" | "update" | "delete">;
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Board = typeof boards.$inferSelect;
export type Card = typeof cards.$inferSelect;

export const ARCHIVED_BOARD = "This board is archived.";
export const ARCHIVED_CARD = "This task is archived.";
const NO_ACCESS = "projects.use";

/** Of these accounts, the ones that are staff right now: active, not a guest and holding an internal role. Read from the database. */
export async function staffIds(executor: Executor, userIds?: readonly string[]): Promise<Set<string>> {
  if (userIds && userIds.length === 0) return new Set();
  const rows = await executor
    .selectDistinct({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(and(isNull(users.archivedAt), eq(users.isGuest, false), inArray(userRoles.roleSlug, [...STAFF_ROLES]), userIds ? inArray(users.id, [...userIds]) : undefined));
  return new Set(rows.map((r) => r.id));
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** Everyone who can be a board member, by name. */
export async function staffPeople(executor: Executor): Promise<{ userId: string; name: string }[]> {
  const ids = [...(await staffIds(executor))];
  const names = await namesOf(executor, ids);
  return ids.map((userId) => ({ userId, name: names.get(userId) ?? "Unknown" })).sort(byName);
}

/**
 * The board and what this person is on it. Membership alone is not enough: the account must still be active staff. A board that does not
 * exist reads the same as one you may not see. `lock` holds the board row for the rest of the transaction, so changes on one board happen
 * one at a time.
 */
export async function boardAccess(executor: Executor, user: AuthzUser, boardId: string, opts: { lock?: boolean } = {}): Promise<{ board: Board; role: MemberRole }> {
  if (!can(user, "projects.use")) throw new ForbiddenError(NO_ACCESS);
  const query = executor.select().from(boards).where(eq(boards.id, boardId));
  const [board] = opts.lock ? await query.for("update") : await query.limit(1);
  if (!board) throw new ForbiddenError(NO_ACCESS);
  const [member] = await executor.select({ role: boardMembers.role }).from(boardMembers).where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.userId, user.id))).limit(1);
  if (!member || !(await staffIds(executor, [user.id])).has(user.id)) throw new ForbiddenError(NO_ACCESS);
  return { board, role: member.role as MemberRole };
}

export function assertLive(board: Board) {
  if (board.archivedAt) throw new ActionFailure(ARCHIVED_BOARD);
}

/** Every change on a board raises its version, which open screens poll. */
export async function touchBoard(tx: Executor, boardId: string): Promise<void> {
  await tx.update(boards).set({ version: sql`${boards.version} + 1`, updatedAt: new Date() }).where(eq(boards.id, boardId));
}

/**
 * Whether the board holds a task made from a ticket this person sent. Archived tasks count: members can still read them. The sender of a
 * ticket must never be able to open its task, so such a person is not added to the board.
 */
export async function sentTicketOnBoard(executor: Executor, boardId: string, userId: string): Promise<boolean> {
  const [found] = await executor
    .select({ id: cards.id })
    .from(cards)
    .innerJoin(supportTickets, eq(supportTickets.id, cards.ticketId))
    .where(and(eq(cards.boardId, boardId), eq(supportTickets.requesterUserId, userId)))
    .limit(1);
  return Boolean(found);
}

export const KEPT_OUT = "That person cannot be added to this board.";

/** Owners who can still act (active staff). */
export async function activeOwnerIds(executor: Executor, boardId: string): Promise<string[]> {
  const rows = await executor.select({ userId: boardMembers.userId }).from(boardMembers).where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.role, "owner")));
  const active = await staffIds(executor, rows.map((r) => r.userId));
  return rows.map((r) => r.userId).filter((id) => active.has(id));
}

export async function boardMemberList(executor: Executor, boardId: string): Promise<{ userId: string; name: string; role: MemberRole }[]> {
  const rows = await executor.select({ userId: boardMembers.userId, role: boardMembers.role }).from(boardMembers).where(eq(boardMembers.boardId, boardId)).orderBy(asc(boardMembers.createdAt));
  const names = await namesOf(executor, rows.map((r) => r.userId));
  return rows.map((r) => ({ userId: r.userId, name: names.get(r.userId) ?? "Unknown", role: r.role as MemberRole })).sort(byName);
}

/** Today as a plain date in the person's own zone (the company zone without a people record). */
export async function todayFor(executor: Executor, userId: string, now = new Date()): Promise<string> {
  const [person] = await executor.select({ id: employees.id }).from(employees).where(and(eq(employees.userId, userId), isNull(employees.archivedAt))).limit(1);
  const zone = person ? (await prefsFor(executor as typeof db, person.id)).zone : DEFAULT_TIMEZONE;
  return formatInZone(now, zone, "yyyy-MM-dd");
}

export const descriptionContext = (cardId: string) => `card:${cardId}:description`;
export const itemContext = (itemId: string) => `card_item:${itemId}`;
export const commentContext = (commentId: string) => `card_comment:${commentId}`;
export const revisionContext = (commentId: string, revisionId: string) => `card_comment_rev:${commentId}:${revisionId}`;

export const templateContext = (templateId: string) => `board_template:${templateId}`;
export const TEMPLATE_UNAVAILABLE = "That template is not available.";

/** What a saved template holds, or null when it cannot be read (a lost key, or a shape this version does not know). */
export function readTemplateContent(templateId: string, contentEnc: string): TemplateContent | null {
  try {
    const parsed = templateContentSchema.safeParse(JSON.parse(fieldCrypto().decrypt(contentEnc, templateContext(templateId))));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The content of a built-in template, or of a saved one that is not archived. */
export async function templateContent(executor: Executor, templateId: string): Promise<TemplateContent> {
  const builtin = BUILTIN_TEMPLATES.find((t) => t.id === templateId);
  if (builtin) return builtin.content;
  if (templateId.startsWith("builtin:")) throw new ActionFailure(TEMPLATE_UNAVAILABLE);
  const [row] = await executor.select().from(boardTemplates).where(and(eq(boardTemplates.id, templateId), isNull(boardTemplates.archivedAt))).limit(1);
  const content = row ? readTemplateContent(row.id, row.contentEnc) : null;
  if (!content) throw new ActionFailure(TEMPLATE_UNAVAILABLE);
  return content;
}

/**
 * Fills a board that was just made: columns, labels, then the starter cards with their due dates counted from the key date. In bulk, in
 * the board's own transaction. Nobody is assigned and nobody is notified.
 */
export async function fillBoard(tx: Tx, actor: { id: string }, boardId: string, content: TemplateContent, keyDate: string): Promise<void> {
  const columnRanks = evenRanks(content.columns.length);
  const columns = content.columns.map((c, i) => ({ id: randomUUID(), boardId, name: c.name, isDone: c.isDone, rank: columnRanks[i]! }));
  await tx.insert(boardColumns).values(columns);
  const labels = content.labels.map((l) => ({ id: randomUUID(), boardId, name: l.name, tone: l.tone }));
  if (labels.length > 0) await tx.insert(boardLabels).values(labels);
  if (content.cards.length === 0) return;

  const ranks = columns.map((_, i) => evenRanks(content.cards.filter((c) => c.column === i).length));
  const next = columns.map(() => 0);
  const now = new Date();
  const made = content.cards.map((card) => ({ id: randomUUID(), card, column: columns.at(card.column)!, rank: ranks.at(card.column)![next[card.column]!++]! }));
  await tx.insert(cards).values(
    made.map(({ id, card, column, rank }) => ({ id, boardId, columnId: column.id, rank, title: card.title, priority: card.priority, dueDate: dueFromOffset(keyDate, card.dueOffsetDays), createdBy: actor.id, createdAt: now, updatedAt: now })),
  );
  await tx.insert(cardEvents).values(made.map(({ id, column }) => ({ cardId: id, actorUserId: actor.id, kind: "created", toValue: column.id })));
  await tx.insert(cardWatchers).values(made.map(({ id }) => ({ cardId: id, userId: actor.id })));
  const labelled = made.flatMap(({ id, card }) => card.labels.map((l) => ({ cardId: id, labelId: labels.at(l)!.id })));
  if (labelled.length > 0) await tx.insert(cardLabels).values(labelled);
  const items = made.flatMap(({ id, card }) => {
    const itemRanks = evenRanks(card.checklist.length);
    return card.checklist.map((text, i) => {
      const itemId = randomUUID();
      return { id: itemId, cardId: id, rank: itemRanks[i]!, textEnc: fieldCrypto().encrypt(text, itemContext(itemId)) };
    });
  });
  if (items.length > 0) await tx.insert(cardChecklistItems).values(items);
}

/**
 * The card, its board and what this person is on it. A board member acts by their role (and nothing else, even when also assigned); a
 * person with no membership row who is assigned sees that card only. A member who stopped being staff gets neither. `lock` holds the
 * board and then the card for the rest of the transaction.
 */
export async function cardAccess(executor: Executor, user: AuthzUser, cardId: string, opts: { lock?: boolean } = {}): Promise<{ card: Card; board: Board; access: Access }> {
  const [found] = await executor.select({ boardId: cards.boardId }).from(cards).where(eq(cards.id, cardId)).limit(1);
  if (!found) throw new ForbiddenError(NO_ACCESS);
  const boardQuery = executor.select().from(boards).where(eq(boards.id, found.boardId));
  const [board] = opts.lock ? await boardQuery.for("update") : await boardQuery;
  const cardQuery = executor.select().from(cards).where(eq(cards.id, cardId));
  const [card] = opts.lock ? await cardQuery.for("update") : await cardQuery;

  const [member] = await executor.select({ role: boardMembers.role }).from(boardMembers).where(and(eq(boardMembers.boardId, board.id), eq(boardMembers.userId, user.id))).limit(1);
  if (member) {
    if (!can(user, "projects.use") || !(await staffIds(executor, [user.id])).has(user.id)) throw new ForbiddenError(NO_ACCESS);
    return { card, board, access: member.role as MemberRole };
  }
  // An archived task is gone from the assignee's view: it may have been put there by mistake.
  if (!can(user, "projects.my_tasks", { ownerUserId: user.id }) || card.archivedAt || board.archivedAt) throw new ForbiddenError(NO_ACCESS);
  const [assigned] = await executor.select({ id: cardAssignees.userId }).from(cardAssignees).where(and(eq(cardAssignees.cardId, cardId), eq(cardAssignees.userId, user.id))).limit(1);
  if (!assigned || !(await activePersonIds(executor, [user.id])).has(user.id)) throw new ForbiddenError(NO_ACCESS);
  return { card, board, access: "assignee" };
}

/** A card, locked, for a person who may do this to it, on a board and card that are not archived. */
export async function cardForWrite(tx: Tx, user: AuthzUser, cardId: string, doing: Doing) {
  const found = await cardAccess(tx, user, cardId, { lock: true });
  if (!allows(found.access, doing)) throw new ForbiddenError(NO_ACCESS);
  assertLive(found.board);
  if (found.card.archivedAt) throw new ActionFailure(ARCHIVED_CARD);
  return found;
}

/** Of these accounts, the ones that are active, not client guests and hold a role. */
export async function activePersonIds(executor: Executor, userIds: readonly string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await executor
    .selectDistinct({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(and(inArray(users.id, [...userIds]), isNull(users.archivedAt), eq(users.isGuest, false)));
  return new Set(rows.map((r) => r.id));
}

export async function cardEvent(tx: Executor, cardId: string, actorUserId: string, kind: string, from: string | null = null, to: string | null = null) {
  await tx.insert(cardEvents).values({ cardId, actorUserId, kind, fromValue: from, toValue: to });
}

/** Every change to a card: its updated time and its board's version. */
export async function touchCard(tx: Executor, card: { id: string; boardId: string }) {
  await tx.update(cards).set({ updatedAt: new Date() }).where(eq(cards.id, card.id));
  await touchBoard(tx, card.boardId);
}

/** The column, when it is a live column of this board. */
export async function columnOnBoard(executor: Executor, boardId: string, columnId: string) {
  const [column] = await executor.select().from(boardColumns).where(and(eq(boardColumns.id, columnId), eq(boardColumns.boardId, boardId), isNull(boardColumns.archivedAt))).limit(1);
  if (!column) throw new ActionFailure("That column is not on this board.");
  return column;
}

/** The rank for a card added at the end of a column. */
export async function endRank(tx: Executor, columnId: string): Promise<string> {
  const live = and(eq(cards.columnId, columnId), isNull(cards.archivedAt));
  const [last] = await tx.select({ rank: cards.rank }).from(cards).where(live).orderBy(desc(cards.rank), desc(cards.id)).limit(1);
  const next = rankBetween(last?.rank ?? null, null);
  if (next) return next;
  const all = await tx.select({ id: cards.id }).from(cards).where(live).orderBy(asc(cards.rank), asc(cards.id));
  const fresh = evenRanks(all.length + 1);
  for (const [i, c] of all.entries()) await tx.update(cards).set({ rank: fresh[i] }).where(eq(cards.id, c.id));
  return fresh[all.length];
}

/** Adds a card at the end of a column, with its history and audit row. The caller has checked the person may edit this live board. */
export async function insertCard(tx: Tx, actor: { id: string; email: string }, input: { boardId: string; columnId: string; title: string; ticketId?: string }): Promise<string> {
  const column = await columnOnBoard(tx, input.boardId, input.columnId);
  const id = randomUUID();
  const now = new Date();
  await tx.insert(cards).values({ id, boardId: input.boardId, columnId: column.id, title: input.title, ticketId: input.ticketId ?? null, rank: await endRank(tx, column.id), completedAt: column.isDone ? now : null, createdBy: actor.id, createdAt: now, updatedAt: now });
  await cardEvent(tx, id, actor.id, "created", null, column.id);
  await tx.insert(cardWatchers).values({ cardId: id, userId: actor.id });
  await writeAudit({ actor, action: "projects.card_create", targetType: "project_card", targetId: id, metadata: { boardId: input.boardId } }, tx);
  await touchBoard(tx, input.boardId);
  return id;
}
