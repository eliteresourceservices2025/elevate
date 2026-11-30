import "server-only";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { fieldCrypto } from "@/lib/crypto";
import { db } from "@/lib/db";
import { pageInfo, paginate, type PageInfo } from "@/lib/pagination";
import { auditLog } from "@/modules/audit/schema";
import { writeAudit } from "@/modules/audit/write";
import { userRoles, users } from "@/modules/core/schema";
import { splitMentions } from "@/modules/messages/mentions";
import { supportTickets } from "@/modules/support/schema";
import { ticketRef } from "@/modules/support/rules";
import { namesOf } from "@/modules/support/ticket-service";
import { monthGrid, parseMonth } from "./calendar";
import { DUE_GROUPS, PRIORITIES, dueGroup, type DueGroup, type LabelTone, type MemberRole, type Priority } from "./rules";
import { boardColumns, boardLabels, boards, cardAssignees, cardChecklistItems, cardCommentRevisions, cardComments, cardEvents, cardFiles, cardLabels, cardWatchers, cards } from "./schema";
import { boardAccess, boardMemberList, cardAccess, commentContext, descriptionContext, itemContext, revisionContext, staffIds, todayFor } from "./service";
import type { Label, Member, Person } from "./board-queries";
import { ticketOwner } from "./ticket-link";
import { barFor, parseZoom, rangeFor, type Zoom } from "./timeline";
import { calendarSchema, cardListSchema, timelineSchema } from "./validators";

// Reading cards. Every query starts with requireUser(); pages wrap them in orNotFound(). A card or board that does not exist reads the
// same as one you may not see.

export type CardChip = {
  id: string;
  title: string;
  priority: Priority;
  dueDate: string | null;
  assignees: Person[];
  items: { done: number; total: number };
  comments: number;
  files: number;
  labels: Label[];
  ticketRef: string | null;
};

export type BoardView = {
  board: { id: string; name: string; archived: boolean };
  role: MemberRole;
  version: number;
  columns: { id: string; name: string; isDone: boolean; cards: CardChip[] }[];
  members: Member[];
  labels: Label[];
};

export type CardItem = { id: string; text: string; done: boolean };
export type CardComment = { id: string; authorName: string; mine: boolean; body: string; createdAt: string; edited: boolean; removed: boolean };
export type CardActivity = { id: string; kind: string; actorName: string | null; from: string | null; to: string | null; createdAt: string };

/** What a contractor/VA assigned to a card sees: this and nothing else (no board name, description, labels, files or history). */
export type AssigneeCard = {
  id: string;
  title: string;
  startDate: string | null;
  dueDate: string | null;
  priority: Priority;
  completed: boolean;
  items: CardItem[];
  comments: CardComment[];
};

export type CardDetail = AssigneeCard & {
  access: MemberRole;
  boardId: string;
  boardName: string;
  boardArchived: boolean;
  description: string;
  archived: boolean;
  columnId: string;
  columns: { id: string; name: string }[];
  assignees: (Person & { member: boolean })[];
  /** A contractor/VA is assigned, so they can read every comment. */
  hasVa: boolean;
  /** Who can be picked: the board's members, then everyone who is not staff. Empty for a viewer. */
  assignable: Person[];
  labelIds: string[];
  boardLabels: Label[];
  activity: CardActivity[];
  ticketRef: string | null;
  watching: boolean;
  /** Who can be mentioned in a comment: people who can open this card. */
  mentionable: Person[];
  files: CardFile[];
};

export type CardFile = { id: string; name: string; size: number; uploadedByName: string; createdAt: string };

export const isMemberCard = (card: CardDetail | AssigneeCard): card is CardDetail => "access" in card;

type Card = typeof cards.$inferSelect;

const inList = (ids: string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

async function ticketRefs(ticketIds: (string | null)[]): Promise<Map<string, string>> {
  const ids = ticketIds.filter((id): id is string => Boolean(id));
  if (ids.length === 0) return new Map();
  const rows = await db.select({ id: supportTickets.id, number: supportTickets.number }).from(supportTickets).where(inArray(supportTickets.id, ids));
  return new Map(rows.map((r) => [r.id, ticketRef(r.number)]));
}

/** The chips for these cards, in the order given. */
async function chips(list: Card[]): Promise<CardChip[]> {
  if (list.length === 0) return [];
  const ids = list.map((c) => c.id);
  const [assigned, items, comments, files, labelled, refs] = await Promise.all([
    db.select().from(cardAssignees).where(inArray(cardAssignees.cardId, ids)).orderBy(asc(cardAssignees.createdAt)),
    db.execute(sql`select card_id::text as id, count(*)::int as total, count(done_at)::int as done from ops.card_checklist_items where removed_at is null and card_id in (${inList(ids)}) group by card_id`),
    db.execute(sql`select card_id::text as id, count(*)::int as n from ops.card_comments where removed_at is null and card_id in (${inList(ids)}) group by card_id`),
    db.execute(sql`select card_id::text as id, count(*)::int as n from ops.card_files where removed_at is null and sha256 is not null and card_id in (${inList(ids)}) group by card_id`),
    db.select({ cardId: cardLabels.cardId, id: boardLabels.id, name: boardLabels.name, tone: boardLabels.tone }).from(cardLabels).innerJoin(boardLabels, and(eq(boardLabels.id, cardLabels.labelId), isNull(boardLabels.archivedAt))).where(inArray(cardLabels.cardId, ids)).orderBy(asc(boardLabels.name)),
    ticketRefs(list.map((c) => c.ticketId)),
  ]);
  const names = await namesOf(db, assigned.map((a) => a.userId));
  const counted = <T extends { id: string }>(rows: unknown) => new Map((rows as T[]).map((r) => [r.id, r]));
  const itemCounts = counted<{ id: string; total: number; done: number }>(items);
  const commentCounts = counted<{ id: string; n: number }>(comments);
  const fileCounts = counted<{ id: string; n: number }>(files);
  return list.map((c) => ({
    id: c.id,
    title: c.title,
    priority: c.priority as Priority,
    dueDate: c.dueDate,
    assignees: assigned.filter((a) => a.cardId === c.id).map((a) => ({ userId: a.userId, name: names.get(a.userId) ?? "Unknown" })),
    items: { done: itemCounts.get(c.id)?.done ?? 0, total: itemCounts.get(c.id)?.total ?? 0 },
    comments: commentCounts.get(c.id)?.n ?? 0,
    files: fileCounts.get(c.id)?.n ?? 0,
    labels: labelled.filter((l) => l.cardId === c.id).map((l) => ({ id: l.id, name: l.name, tone: l.tone as LabelTone })),
    ticketRef: c.ticketId ? (refs.get(c.ticketId) ?? null) : null,
  }));
}

const liveCards = (boardId: string) => db.select().from(cards).where(and(eq(cards.boardId, boardId), isNull(cards.archivedAt))).orderBy(asc(cards.rank), asc(cards.id));
const liveColumns = (boardId: string) => db.select().from(boardColumns).where(and(eq(boardColumns.boardId, boardId), isNull(boardColumns.archivedAt))).orderBy(asc(boardColumns.rank), asc(boardColumns.id));
const labelsOf = async (boardId: string): Promise<Label[]> =>
  (await db.select().from(boardLabels).where(and(eq(boardLabels.boardId, boardId), isNull(boardLabels.archivedAt))).orderBy(asc(boardLabels.name))).map((l) => ({ id: l.id, name: l.name, tone: l.tone as LabelTone }));

export async function getBoard(boardId: string): Promise<BoardView> {
  const user = await requireUser();
  await authorize(user, "projects.use");
  const { board, role } = await boardAccess(db, user, boardId);
  const [columns, all, members, labels] = await Promise.all([liveColumns(boardId), liveCards(boardId), boardMemberList(db, boardId), labelsOf(boardId)]);
  const made = await chips(all);
  return {
    board: { id: board.id, name: board.name, archived: Boolean(board.archivedAt) },
    role,
    version: board.version,
    columns: columns.map((col) => ({ id: col.id, name: col.name, isDone: col.isDone, cards: made.filter((_, i) => all.at(i)?.columnId === col.id) })),
    members,
    labels,
  };
}

export type CardRow = { id: string; title: string; columnName: string; assignees: Person[]; dueDate: string | null; priority: Priority };
export type CardPage = { rows: CardRow[]; info: PageInfo };

/** The list view: every live card of a board, sorted and paged. */
export async function listBoardCards(input: unknown): Promise<CardPage> {
  const user = await requireUser();
  await authorize(user, "projects.use");
  const { boardId, sort, page, pageSize } = cardListSchema.parse(input);
  await boardAccess(db, user, boardId);
  const [columns, all] = await Promise.all([liveColumns(boardId), liveCards(boardId)]);
  const made = await chips(all);
  const rows = columns.flatMap((col) =>
    made.filter((_, i) => all.at(i)?.columnId === col.id).map((c): CardRow => ({ id: c.id, title: c.title, columnName: col.name, assignees: c.assignees, dueDate: c.dueDate, priority: c.priority })),
  );
  const descending = sort.startsWith("-");
  const by = sort.replace("-", "");
  const position = new Map(rows.map((r, i) => [r.id, i]));
  // Cards without a value (nobody assigned, no due date) go last either way.
  const value = (r: CardRow): string | number | null =>
    by === "card" ? r.title.toLowerCase() : by === "assigned" ? (r.assignees[0]?.name.toLowerCase() ?? null) : by === "due" ? r.dueDate : by === "priority" ? -PRIORITIES.indexOf(r.priority) : position.get(r.id)!;
  rows.sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    const order = typeof x === "number" ? x - (y as number) : x.localeCompare(y as string);
    return descending ? -order : order;
  });
  const info = pageInfo(rows.length, page, pageSize);
  return { rows: paginate(rows, info.page, info.pageSize).rows, info };
}

export type CalendarCard = { id: string; title: string; priority: Priority; dueDate: string | null; done: boolean; assignees: Person[]; ticketRef: string | null };
export type CalendarView = { month: string; today: string; dated: CalendarCard[]; undated: CalendarCard[] };

/** One month of a board: the cards due in the weeks shown, and the open cards with no due date. */
export async function getCalendar(input: unknown): Promise<CalendarView> {
  const user = await requireUser();
  await authorize(user, "projects.use");
  const parsed = calendarSchema.parse(input);
  const { boardId } = parsed;
  await boardAccess(db, user, boardId);
  const today = await todayFor(db, user.id);
  const month = parseMonth(parsed.month, today);
  const days = monthGrid(month).flat();
  const live = and(eq(cards.boardId, boardId), isNull(cards.archivedAt));
  const [columns, dated, undated] = await Promise.all([
    liveColumns(boardId),
    db.select().from(cards).where(and(live, gte(cards.dueDate, days[0]!), lte(cards.dueDate, days.at(-1)!))).orderBy(asc(cards.rank), asc(cards.id)),
    db.select().from(cards).where(and(live, isNull(cards.dueDate), isNull(cards.completedAt))).orderBy(asc(cards.rank), asc(cards.id)),
  ]);
  const all = [...dated, ...undated];
  if (all.length === 0) return { month, today, dated: [], undated: [] };
  const [assigned, refs] = await Promise.all([
    db.select().from(cardAssignees).where(inArray(cardAssignees.cardId, all.map((c) => c.id))).orderBy(asc(cardAssignees.createdAt)),
    ticketRefs(all.map((c) => c.ticketId)),
  ]);
  const names = await namesOf(db, assigned.map((a) => a.userId));
  const order = new Map(columns.map((c, i) => [c.id, i]));
  // Board order (column, then place in it). Both sorts are stable, so a day keeps it.
  const inBoardOrder = (list: Card[]) => [...list].sort((a, b) => (order.get(a.columnId) ?? 0) - (order.get(b.columnId) ?? 0));
  const shown = (c: Card): CalendarCard => ({
    id: c.id,
    title: c.title,
    priority: c.priority as Priority,
    dueDate: c.dueDate,
    done: Boolean(c.completedAt),
    assignees: assigned.filter((a) => a.cardId === c.id).map((a) => ({ userId: a.userId, name: names.get(a.userId) ?? "Unknown" })),
    ticketRef: c.ticketId ? (refs.get(c.ticketId) ?? null) : null,
  });
  return {
    month,
    today,
    dated: inBoardOrder(dated).sort((a, b) => a.dueDate!.localeCompare(b.dueDate!)).map(shown),
    undated: inBoardOrder(undated).map(shown),
  };
}

export type TimelineCard = { id: string; title: string; priority: Priority; startDate: string | null; dueDate: string | null; done: boolean; columnId: string; assignees: Person[]; ticketRef: string | null };
export type TimelineView = { zoom: Zoom; first: string; last: string; days: number; today: string; columns: { id: string; name: string }[]; dated: TimelineCard[]; undated: TimelineCard[] };

/** The shown weeks of a board: the cards whose days touch them, and the open cards with no date at all. */
export async function getTimeline(input: unknown): Promise<TimelineView> {
  const user = await requireUser();
  await authorize(user, "projects.use");
  const parsed = timelineSchema.parse(input);
  const { boardId } = parsed;
  await boardAccess(db, user, boardId);
  const today = await todayFor(db, user.id);
  const zoom = parseZoom(parsed.zoom);
  const range = rangeFor(parsed.from, zoom, today);
  const [columns, all] = await Promise.all([liveColumns(boardId), liveCards(boardId)]);
  const dated = all.filter((c) => barFor(c, range) !== null);
  const undated = all.filter((c) => !c.startDate && !c.dueDate && !c.completedAt);
  const shownCards = [...dated, ...undated];
  const [assigned, refs] = shownCards.length
    ? await Promise.all([
        db.select().from(cardAssignees).where(inArray(cardAssignees.cardId, shownCards.map((c) => c.id))).orderBy(asc(cardAssignees.createdAt)),
        ticketRefs(shownCards.map((c) => c.ticketId)),
      ])
    : [[], new Map<string, string>()];
  const names = await namesOf(db, assigned.map((a) => a.userId));
  const order = new Map(columns.map((c, i) => [c.id, i]));
  // Board order: column, then place in it (the sort is stable).
  const inBoardOrder = (list: Card[]) => [...list].sort((a, b) => (order.get(a.columnId) ?? 0) - (order.get(b.columnId) ?? 0));
  const shown = (c: Card): TimelineCard => ({
    id: c.id,
    title: c.title,
    priority: c.priority as Priority,
    startDate: c.startDate,
    dueDate: c.dueDate,
    done: Boolean(c.completedAt),
    columnId: c.columnId,
    assignees: assigned.filter((a) => a.cardId === c.id).map((a) => ({ userId: a.userId, name: names.get(a.userId) ?? "Unknown" })),
    ticketRef: c.ticketId ? (refs.get(c.ticketId) ?? null) : null,
  });
  return {
    zoom,
    first: range.first,
    last: range.last,
    days: range.days,
    today,
    columns: columns.map((c) => ({ id: c.id, name: c.name })),
    dated: inBoardOrder(dated).map(shown),
    undated: inBoardOrder(undated).map(shown),
  };
}

async function itemsOf(cardId: string): Promise<CardItem[]> {
  const rows = await db.select().from(cardChecklistItems).where(and(eq(cardChecklistItems.cardId, cardId), isNull(cardChecklistItems.removedAt))).orderBy(asc(cardChecklistItems.rank), asc(cardChecklistItems.createdAt));
  return rows.map((i) => ({ id: i.id, text: fieldCrypto().decrypt(i.textEnc, itemContext(i.id)), done: Boolean(i.doneAt) }));
}

/** Every comment on the card, oldest first, showing the newest revision. A removed one carries no text. */
async function commentsOf(cardId: string, viewerId: string): Promise<CardComment[]> {
  const rows = await db.select().from(cardComments).where(eq(cardComments.cardId, cardId)).orderBy(asc(cardComments.createdAt), asc(cardComments.id));
  if (rows.length === 0) return [];
  const revisions = await db.select().from(cardCommentRevisions).where(inArray(cardCommentRevisions.commentId, rows.map((r) => r.id))).orderBy(asc(cardCommentRevisions.createdAt));
  const names = await namesOf(db, rows.map((r) => r.authorUserId));
  return rows.map((r) => {
    const revision = revisions.filter((v) => v.commentId === r.id).at(-1);
    const body = r.removedAt ? "" : revision ? fieldCrypto().decrypt(revision.bodyEnc, revisionContext(r.id, revision.id)) : fieldCrypto().decrypt(r.bodyEnc, commentContext(r.id));
    return { id: r.id, authorName: names.get(r.authorUserId) ?? "Unknown", mine: r.authorUserId === viewerId, body, createdAt: r.createdAt.toISOString(), edited: Boolean(revision) && !r.removedAt, removed: Boolean(r.removedAt) };
  });
}

async function activityOf(cardId: string, columnNames: Map<string, string>): Promise<CardActivity[]> {
  const rows = await db.select().from(cardEvents).where(eq(cardEvents.cardId, cardId)).orderBy(desc(cardEvents.createdAt), desc(cardEvents.id)).limit(50);
  const personKinds = new Set(["assigned", "unassigned"]);
  const names = await namesOf(db, rows.flatMap((e) => [e.actorUserId, ...(personKinds.has(e.kind) ? [e.fromValue, e.toValue] : [])]));
  const shown = (kind: string, value: string | null): string | null => {
    if (!value) return null;
    if (personKinds.has(kind)) return names.get(value) ?? "Unknown";
    if (kind === "column" || kind === "created" || kind === "restored") return columnNames.get(value) ?? "a removed column";
    if (kind === "priority" || kind === "start_date" || kind === "due_date") return value;
    return null;
  };
  return rows.map((e) => ({ id: e.id, kind: e.kind, actorName: e.actorUserId ? (names.get(e.actorUserId) ?? "Unknown") : null, from: shown(e.kind, e.fromValue), to: shown(e.kind, e.toValue), createdAt: e.createdAt.toISOString() }));
}

async function filesOf(cardId: string): Promise<CardFile[]> {
  const rows = await db.select().from(cardFiles).where(and(eq(cardFiles.cardId, cardId), isNull(cardFiles.removedAt), isNotNull(cardFiles.sha256))).orderBy(asc(cardFiles.createdAt));
  const names = await namesOf(db, rows.map((r) => r.uploadedBy));
  return rows.map((r) => ({ id: r.id, name: r.fileName, size: r.sizeBytes ?? 0, uploadedByName: names.get(r.uploadedBy) ?? "Unknown", createdAt: r.createdAt.toISOString() }));
}

/** A visit: an open card reloads itself, and those reloads are not new openings. */
const VIEW_WINDOW_MS = 10 * 60_000;

async function auditView(user: Awaited<ReturnType<typeof requireUser>>, cardId: string) {
  const [seen] = await db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(and(eq(auditLog.targetType, "project_card"), eq(auditLog.targetId, cardId), eq(auditLog.action, "projects.card_view"), eq(auditLog.actorUserId, user.id), gt(auditLog.occurredAt, new Date(Date.now() - VIEW_WINDOW_MS))))
    .limit(1);
  if (!seen) await writeAudit({ actor: user, action: "projects.card_view", targetType: "project_card", targetId: cardId });
}

const NAMELESS = "Staff member";
/** An account with no people record is named by its email address, which an assignee is not given. */
const safeName = (name: string) => (name.includes("@") ? NAMELESS : name);

/** A comment as an assignee gets it: names only, no account ids inside mentions and no email addresses. */
function forAssignee(comment: CardComment): CardComment {
  const body = splitMentions(comment.body)
    .map((part) => ("text" in part ? part.text : `@${safeName(part.mention.name)}`))
    .join("");
  return { ...comment, authorName: safeName(comment.authorName), body };
}

/** One card. Opening it is recorded once per visit. A person who is only assigned gets the card-only view. */
export async function getCard(cardId: string): Promise<CardDetail | AssigneeCard> {
  const user = await requireUser();
  await authorize(user, "projects.my_tasks", { ownerUserId: user.id });
  const { card, board, access } = await cardAccess(db, user, cardId);
  await auditView(user, card.id);
  const [items, written] = await Promise.all([itemsOf(card.id), commentsOf(card.id, user.id)]);
  const comments = access === "assignee" ? written.map(forAssignee) : written;
  const shared: AssigneeCard = {
    id: card.id,
    title: card.title,
    startDate: card.startDate,
    dueDate: card.dueDate,
    priority: card.priority as Priority,
    completed: Boolean(card.completedAt),
    items,
    comments,
  };
  if (access === "assignee") return shared;

  const [columns, members, labels, assigned, labelled, refs] = await Promise.all([
    db.select().from(boardColumns).where(eq(boardColumns.boardId, board.id)).orderBy(asc(boardColumns.rank), asc(boardColumns.id)),
    boardMemberList(db, board.id),
    labelsOf(board.id),
    db.select({ userId: cardAssignees.userId }).from(cardAssignees).where(eq(cardAssignees.cardId, card.id)).orderBy(asc(cardAssignees.createdAt)),
    db.select({ id: cardLabels.labelId }).from(cardLabels).where(eq(cardLabels.cardId, card.id)),
    ticketRefs([card.ticketId]),
  ]);
  const assigneeNames = await namesOf(db, assigned.map((a) => a.userId));
  const assignees = assigned.map((a) => ({ userId: a.userId, name: assigneeNames.get(a.userId) ?? "Unknown", member: members.some((m) => m.userId === a.userId) }));

  let assignable: Person[] = [];
  if (access !== "viewer") {
    // Members, then contractors/VAs: any other staff person has to join the board first.
    // Active accounts that hold a role: one with none cannot be assigned.
    const active = await db.selectDistinct({ id: users.id }).from(users).innerJoin(userRoles, eq(userRoles.userId, users.id)).where(and(isNull(users.archivedAt), eq(users.isGuest, false)));
    const staff = await staffIds(db);
    const others = active.map((u) => u.id).filter((id) => !staff.has(id) && !members.some((m) => m.userId === id));
    const names = await namesOf(db, others);
    // The person who sent the ticket cannot be put on its task.
    const requester = card.ticketId ? (await ticketOwner(db, card.ticketId))?.requesterUserId : null;
    assignable = [
      ...members.filter((m) => staff.has(m.userId)).map(({ userId, name }) => ({ userId, name })),
      ...others.map((userId) => ({ userId, name: names.get(userId) ?? "Unknown" })).sort((a, b) => a.name.localeCompare(b.name)),
    ].filter((p) => p.userId !== requester);
  }

  return {
    ...shared,
    access,
    boardId: board.id,
    boardName: board.name,
    boardArchived: Boolean(board.archivedAt),
    description: card.descriptionEnc ? fieldCrypto().decrypt(card.descriptionEnc, descriptionContext(card.id)) : "",
    archived: Boolean(card.archivedAt),
    columnId: card.columnId,
    columns: columns.filter((c) => !c.archivedAt).map((c) => ({ id: c.id, name: c.name })),
    assignees,
    hasVa: assignees.some((a) => !a.member),
    assignable,
    labelIds: labelled.map((l) => l.id).filter((id) => labels.some((x) => x.id === id)),
    boardLabels: labels,
    activity: await activityOf(card.id, new Map(columns.map((c) => [c.id, c.name]))),
    ticketRef: card.ticketId ? (refs.get(card.ticketId) ?? null) : null,
    watching: (await db.select({ id: cardWatchers.userId }).from(cardWatchers).where(and(eq(cardWatchers.cardId, card.id), eq(cardWatchers.userId, user.id)))).length > 0,
    mentionable: [...members.map(({ userId, name }) => ({ userId, name })), ...assignees.filter((a) => !a.member).map(({ userId, name }) => ({ userId, name }))].filter((p) => p.userId !== user.id),
    files: await filesOf(card.id),
  };
}

export type MyTask = { id: string; title: string; dueDate: string | null; priority: Priority; boardName: string | null; ticketRef: string | null };
export type MyTaskGroup = { group: DueGroup; tasks: MyTask[] };

/** The open cards assigned to this person. The board name and ticket number show only for boards they are a member of. */
export async function listMyTasks(): Promise<MyTaskGroup[]> {
  const user = await requireUser();
  await authorize(user, "projects.my_tasks", { ownerUserId: user.id });
  const rows = (await db.execute(sql`
    select c.id::text as id, m.role as member_role
    from ops.card_assignees a
    join ops.cards c on c.id = a.card_id and c.archived_at is null and c.completed_at is null
    join ops.boards b on b.id = c.board_id and b.archived_at is null
    left join ops.board_members m on m.board_id = b.id and m.user_id = a.user_id
    where a.user_id = ${user.id}`)) as unknown as { id: string; member_role: string | null }[];
  // Someone who is on the board but no longer staff sees nothing of it.
  const isStaff = (await staffIds(db, [user.id])).has(user.id);
  const visible = rows.filter((r) => !r.member_role || isStaff);
  if (visible.length === 0) return [];
  const found = await db
    .select({ card: cards, boardName: boards.name })
    .from(cards)
    .innerJoin(boards, eq(boards.id, cards.boardId))
    .where(inArray(cards.id, visible.map((r) => r.id)));
  const member = new Set(visible.filter((r) => r.member_role).map((r) => r.id));
  const refs = await ticketRefs(found.filter((f) => member.has(f.card.id)).map((f) => f.card.ticketId));
  const today = await todayFor(db, user.id);
  const tasks = found.map(({ card, boardName }) => ({
    id: card.id,
    title: card.title,
    dueDate: card.dueDate,
    priority: card.priority as Priority,
    boardName: member.has(card.id) ? boardName : null,
    ticketRef: member.has(card.id) && card.ticketId ? (refs.get(card.ticketId) ?? null) : null,
  }));
  tasks.sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || PRIORITIES.indexOf(b.priority) - PRIORITIES.indexOf(a.priority) || a.title.localeCompare(b.title));
  return DUE_GROUPS.map((group) => ({ group, tasks: tasks.filter((t) => dueGroup(t.dueDate, today) === group) })).filter((g) => g.tasks.length > 0);
}
