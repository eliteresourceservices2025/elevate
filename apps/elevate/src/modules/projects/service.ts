import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { ForbiddenError, can, type AuthzUser } from "@/lib/authz";
import { db } from "@/lib/db";
import { ActionFailure } from "@/lib/run-action";
import { DEFAULT_TIMEZONE, formatInZone } from "@/lib/time";
import { prefsFor } from "@/modules/attendance/service";
import { userRoles, users } from "@/modules/core/schema";
import { employees } from "@/modules/people/schema";
import { namesOf } from "@/modules/support/ticket-service";
import { STAFF_ROLES, type MemberRole } from "./rules";
import { boardMembers, boards } from "./schema";

// The gates and shared steps of boards. Server-only (not actions): callers run requireUser() and authorize() first.

export type Executor = Pick<typeof db, "select" | "selectDistinct" | "execute" | "insert" | "update" | "delete">;
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Board = typeof boards.$inferSelect;

export const ARCHIVED_BOARD = "This board is archived.";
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
