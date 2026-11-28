import "server-only";
import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import { ForbiddenError, can, type AuthzUser } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import type { Route, Status } from "@/modules/support/rules";
import { supportTickets } from "@/modules/support/schema";
import { canHandle } from "@/modules/support/ticket-service";
import { boardColumns, boardMembers, boards, cards } from "./schema";
import { boardAccess, staffIds, type Executor } from "./service";

// The link between a support ticket and a task. It lives on the card only: nothing about a task is ever written on, or shown with, the
// ticket to the person who sent it. Reading the ticket's handling fields here never writes to the Support desk's tables.

export async function ticketOwner(executor: Executor, ticketId: string, lock = false) {
  const query = executor
    .select({ requesterUserId: supportTickets.requesterUserId, employeeId: supportTickets.employeeId, route: supportTickets.route, status: supportTickets.status })
    .from(supportTickets)
    .where(eq(supportTickets.id, ticketId));
  const [row] = lock ? await query.for("update") : await query.limit(1);
  return row ? { ...row, route: row.route as Route, status: row.status as Status } : null;
}

/** The ticket this card was made from, when the person may resolve it now: they handle it and it is not resolved or closed. */
export async function resolvableTicket(executor: Executor, user: AuthzUser, ticketId: string): Promise<string | null> {
  const ticket = await ticketOwner(executor, ticketId);
  if (!ticket || ticket.status === "resolved" || ticket.status === "closed") return null;
  return (await canHandle(executor, user, ticket)) ? ticketId : null;
}

export type TicketTask = { cardId: string; boardId: string; boardName: string; done: boolean } | { hidden: true } | null;

/** The live task of a ticket, for a handler of it. A handler who is not on that board learns only that there is one. */
export async function taskForTicket(ticketId: string): Promise<TicketTask> {
  const user = await requireUser();
  const ticket = await ticketOwner(db, ticketId);
  if (!ticket || !(await canHandle(db, user, ticket))) throw new ForbiddenError("support.handle");
  const [card] = await db.select({ id: cards.id, boardId: cards.boardId, completedAt: cards.completedAt }).from(cards).where(and(eq(cards.ticketId, ticketId), isNull(cards.archivedAt))).limit(1);
  if (!card) return null;
  try {
    const { board } = await boardAccess(db, user, card.boardId);
    return { cardId: card.id, boardId: board.id, boardName: board.name, done: Boolean(card.completedAt) };
  } catch (error) {
    if (error instanceof ForbiddenError) return { hidden: true };
    throw error;
  }
}

export type TaskTarget = { id: string; name: string; columns: { id: string; name: string }[] };

/** The boards this person can add a task to, with their columns. Empty for someone without boards. */
export async function taskTargets(): Promise<TaskTarget[]> {
  const user = await requireUser();
  if (!can(user, "projects.use") || !(await staffIds(db, [user.id])).has(user.id)) return [];
  const mine = await db
    .select({ id: boards.id, name: boards.name })
    .from(boards)
    .innerJoin(boardMembers, and(eq(boardMembers.boardId, boards.id), eq(boardMembers.userId, user.id), ne(boardMembers.role, "viewer")))
    .where(isNull(boards.archivedAt))
    .orderBy(asc(boards.name));
  if (mine.length === 0) return [];
  const columns = await db
    .select({ id: boardColumns.id, boardId: boardColumns.boardId, name: boardColumns.name })
    .from(boardColumns)
    .where(and(inArray(boardColumns.boardId, mine.map((b) => b.id)), isNull(boardColumns.archivedAt)))
    .orderBy(asc(boardColumns.rank), asc(boardColumns.id));
  return mine.map((b) => ({ id: b.id, name: b.name, columns: columns.filter((c) => c.boardId === b.id).map((c) => ({ id: c.id, name: c.name })) }));
}
