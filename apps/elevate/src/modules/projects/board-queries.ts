import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { namesOf } from "@/modules/support/ticket-service";
import type { LabelTone, MemberRole } from "./rules";
import { boardColumns, boardLabels, boardMembers, boards } from "./schema";
import { boardAccess, boardMemberList, staffIds, staffPeople, todayFor } from "./service";
import { boardListSchema } from "./validators";

// Reading boards. Every query starts with requireUser(); pages wrap them in orNotFound().

export type Person = { userId: string; name: string };
export type Member = Person & { role: MemberRole };
export type Label = { id: string; name: string; tone: LabelTone };
export type BoardSummary = { id: string; name: string; description: string; role: MemberRole; archived: boolean; openCount: number; overdueCount: number; members: Person[] };
/** What HR and Super Admin see of every board: names and people, never anything from a card. */
export type BoardListing = { id: string; name: string; archived: boolean; memberCount: number; members: Member[]; owners: Person[]; myRole: MemberRole | null };
export type BoardSettings = {
  board: { id: string; name: string; description: string; archived: boolean };
  role: MemberRole;
  /** The signed-in person, so they can leave. */
  userId: string;
  /** What the open screen compares against to notice a change. */
  version: number;
  members: Member[];
  columns: { id: string; name: string; isDone: boolean }[];
  labels: Label[];
  /** Staff who are not on the board yet (for owners, to add). */
  candidates: Person[];
};

/** The boards this person is on. */
export async function listMyBoards(input: unknown): Promise<BoardSummary[]> {
  const user = await requireUser();
  await authorize(user, "projects.use");
  const { archived } = boardListSchema.parse(input);
  if (!(await staffIds(db, [user.id])).has(user.id)) return [];
  const mine = await db
    .select({ board: boards, role: boardMembers.role })
    .from(boards)
    .innerJoin(boardMembers, and(eq(boardMembers.boardId, boards.id), eq(boardMembers.userId, user.id)))
    .where(archived ? isNotNull(boards.archivedAt) : isNull(boards.archivedAt))
    .orderBy(desc(boards.updatedAt));
  if (mine.length === 0) return [];
  const ids = mine.map((m) => m.board.id);
  const today = await todayFor(db, user.id);
  const counts = (await db.execute(sql`
    select board_id::text as board_id,
      count(*) filter (where completed_at is null)::int as open,
      count(*) filter (where completed_at is null and due_date < ${today})::int as overdue
    from ops.cards where archived_at is null and board_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
    group by board_id`)) as unknown as { board_id: string; open: number; overdue: number }[];
  const members = await db.select({ boardId: boardMembers.boardId, userId: boardMembers.userId }).from(boardMembers).where(inArray(boardMembers.boardId, ids)).orderBy(asc(boardMembers.createdAt));
  const names = await namesOf(db, members.map((m) => m.userId));
  return mine.map(({ board, role }) => {
    const count = counts.find((c) => c.board_id === board.id);
    return {
      id: board.id,
      name: board.name,
      description: board.description,
      role: role as MemberRole,
      archived: Boolean(board.archivedAt),
      openCount: count?.open ?? 0,
      overdueCount: count?.overdue ?? 0,
      members: members.filter((m) => m.boardId === board.id).map((m) => ({ userId: m.userId, name: names.get(m.userId) ?? "Unknown" })),
    };
  });
}

/** Every board, for HR and Super Admin to manage: name and people only. */
export async function listAllBoards(input: unknown): Promise<BoardListing[]> {
  const user = await requireUser();
  await authorize(user, "projects.manage_all");
  const { archived } = boardListSchema.parse(input);
  const all = await db
    .select({ id: boards.id, name: boards.name, archivedAt: boards.archivedAt })
    .from(boards)
    .where(archived ? isNotNull(boards.archivedAt) : isNull(boards.archivedAt))
    .orderBy(asc(boards.name));
  if (all.length === 0) return [];
  const members = await db.select().from(boardMembers).where(inArray(boardMembers.boardId, all.map((b) => b.id)));
  const names = await namesOf(db, members.map((m) => m.userId));
  return all.map((b) => {
    const on = members
      .filter((m) => m.boardId === b.id)
      .map((m) => ({ userId: m.userId, name: names.get(m.userId) ?? "Unknown", role: m.role as MemberRole }))
      .sort((a, c) => a.name.localeCompare(c.name));
    return {
      id: b.id,
      name: b.name,
      archived: Boolean(b.archivedAt),
      memberCount: on.length,
      members: on,
      owners: on.filter((m) => m.role === "owner").map(({ userId, name }) => ({ userId, name })),
      myRole: on.find((m) => m.userId === user.id)?.role ?? null,
    };
  });
}

/** Who can be picked as a new owner or member. */
export async function listStaff(): Promise<Person[]> {
  const user = await requireUser();
  await authorize(user, "projects.use");
  return staffPeople(db);
}

export async function getBoardSettings(boardId: string): Promise<BoardSettings> {
  const user = await requireUser();
  await authorize(user, "projects.use");
  const { board, role } = await boardAccess(db, user, boardId);
  const [members, columns, labels, staff] = await Promise.all([
    boardMemberList(db, boardId),
    db.select().from(boardColumns).where(and(eq(boardColumns.boardId, boardId), isNull(boardColumns.archivedAt))).orderBy(asc(boardColumns.rank), asc(boardColumns.id)),
    db.select().from(boardLabels).where(and(eq(boardLabels.boardId, boardId), isNull(boardLabels.archivedAt))).orderBy(asc(boardLabels.name)),
    role === "owner" ? staffPeople(db) : Promise.resolve([]),
  ]);
  return {
    board: { id: board.id, name: board.name, description: board.description, archived: Boolean(board.archivedAt) },
    role,
    userId: user.id,
    version: board.version,
    members,
    columns: columns.map((c) => ({ id: c.id, name: c.name, isDone: c.isDone })),
    labels: labels.map((l) => ({ id: l.id, name: l.name, tone: l.tone as LabelTone })),
    candidates: staff.filter((p) => !members.some((m) => m.userId === p.userId)),
  };
}

export async function boardVersion(boardId: string): Promise<number> {
  const user = await requireUser();
  await authorize(user, "projects.use");
  return (await boardAccess(db, user, boardId)).board.version;
}
