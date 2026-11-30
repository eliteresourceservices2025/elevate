import "server-only";
import { and, asc, desc, eq, inArray, ne, notInArray, sql, type SQL } from "drizzle-orm";
import { cache } from "react";
import { ForbiddenError, authorize, can, scopeFor, type AuthzUser } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { fieldCrypto } from "@/lib/crypto";
import { db } from "@/lib/db";
import { pageInfo, paginate, type PageInfo } from "@/lib/pagination";
import { listCorrectionsForLink, type LinkableCorrection } from "@/modules/attendance/queries";
import { writeAudit } from "@/modules/audit/write";
import { timeChainUserIds, timeChainsByEmployee, timeDownlineEmployeeIds } from "@/modules/org/service";
import { isOverdue, ticketRef, type Category, type Priority, type Route, type Status } from "./rules";
import { supportTicketEvents, supportTicketFiles, supportTicketMessages, supportTickets } from "./schema";
import { authzUsers, bodyContext, canHandle, handlerAudience, messageContext, namesOf, standingOn, subjectContext } from "./ticket-service";
import { deskSchema, myTicketsSchema } from "./ticket-validators";

// Reading the Support desk. Every query starts with requireUser(); pages wrap them in orNotFound(). A ticket that does not exist
// reads the same as one you may not see.

export type TicketRow = {
  id: string;
  ref: string;
  subject: string;
  category: Category;
  priority: Priority;
  status: Status;
  route: Route;
  requesterName: string;
  assigneeUserId: string | null;
  assigneeName: string | null;
  createdAt: string;
  firstReplyDueAt: string;
  firstRepliedAt: string | null;
  overdue: boolean;
};

export type TicketMessage = { id: string; kind: "reply" | "internal_note"; authorName: string; mine: boolean; fromRequester: boolean; body: string; createdAt: string };
export type TicketEvent = { id: string; kind: string; from: string | null; to: string | null; actorName: string | null; createdAt: string };

export type TicketDetail = TicketRow & {
  standing: "requester" | "handler";
  details: string;
  workDate: string | null;
  messages: TicketMessage[];
  /** The requester sees status changes only; handlers see all of the history. */
  events: TicketEvent[];
  files: { id: string; purged: boolean }[];
  correctionId: string | null;
  /** The person's time corrections the viewer may link (empty when the viewer may not see them). */
  corrections: LinkableCorrection[];
};

export type TicketPage = { rows: TicketRow[]; info: PageInfo };

type Ticket = typeof supportTickets.$inferSelect;

const subjectOf = (t: Ticket) => fieldCrypto().decrypt(t.subjectEnc, subjectContext(t.id));

async function toRows(tickets: Ticket[], now = new Date()): Promise<TicketRow[]> {
  const names = await namesOf(db, tickets.flatMap((t) => [t.requesterUserId, t.assigneeUserId]));
  return tickets.map((t) => ({
    id: t.id,
    ref: ticketRef(t.number),
    subject: subjectOf(t),
    category: t.category as Category,
    priority: t.priority as Priority,
    status: t.status as Status,
    route: t.route as Route,
    requesterName: names.get(t.requesterUserId) ?? "Unknown",
    assigneeUserId: t.assigneeUserId,
    assigneeName: t.assigneeUserId ? (names.get(t.assigneeUserId) ?? "Unknown") : null,
    createdAt: t.createdAt.toISOString(),
    firstReplyDueAt: t.firstReplyDueAt.toISOString(),
    firstRepliedAt: t.firstRepliedAt?.toISOString() ?? null,
    overdue: isOverdue({ status: t.status as Status, firstRepliedAt: t.firstRepliedAt, firstReplyDueAt: t.firstReplyDueAt }, now),
  }));
}

async function ticketById(id: string): Promise<Ticket> {
  const [t] = /^[0-9a-f-]{36}$/i.test(id) ? await db.select().from(supportTickets).where(eq(supportTickets.id, id)).limit(1) : [];
  if (!t) throw new ForbiddenError("support.handle");
  return t;
}

/** One ticket with its thread. A handler's visit is logged. */
export async function getTicket(ticketId: string): Promise<TicketDetail> {
  const user = await requireUser();
  const t = await ticketById(ticketId);
  const standing = await standingOn(db, user, { requesterUserId: t.requesterUserId, employeeId: t.employeeId, route: t.route as Route });
  const handler = standing === "handler";

  const messages = await db
    .select()
    .from(supportTicketMessages)
    // The requester's query never even reads an internal note.
    .where(and(eq(supportTicketMessages.ticketId, t.id), handler ? undefined : eq(supportTicketMessages.kind, "reply")))
    .orderBy(asc(supportTicketMessages.createdAt), asc(supportTicketMessages.id));
  const events = await db
    .select()
    .from(supportTicketEvents)
    .where(and(eq(supportTicketEvents.ticketId, t.id), handler ? undefined : inArray(supportTicketEvents.kind, ["created", "status"])))
    .orderBy(asc(supportTicketEvents.createdAt), asc(supportTicketEvents.id));
  const files = await db.select({ id: supportTicketFiles.id, purgedAt: supportTicketFiles.purgedAt }).from(supportTicketFiles).where(eq(supportTicketFiles.ticketId, t.id)).orderBy(asc(supportTicketFiles.createdAt));
  const names = await namesOf(db, [...messages.map((m) => m.authorUserId), ...events.map((e) => e.actorUserId)]);
  const [row] = await toRows([t]);
  if (handler) await writeAudit({ actor: user, action: "support.view", targetType: "support_ticket", targetId: t.id });

  return {
    ...row,
    standing,
    details: fieldCrypto().decrypt(t.bodyEnc, bodyContext(t.id)),
    workDate: t.workDate,
    messages: messages.map((m) => ({
      id: m.id,
      kind: m.kind as "reply" | "internal_note",
      authorName: names.get(m.authorUserId) ?? "Unknown",
      mine: m.authorUserId === user.id,
      fromRequester: m.authorUserId === t.requesterUserId,
      body: fieldCrypto().decrypt(m.bodyEnc, messageContext(t.id, m.id)),
      createdAt: m.createdAt.toISOString(),
    })),
    events: events.map((e) => ({ id: e.id, kind: e.kind, from: e.fromValue, to: e.toValue, actorName: e.actorUserId ? (names.get(e.actorUserId) ?? "Unknown") : null, createdAt: e.createdAt.toISOString() })),
    files: files.map((f) => ({ id: f.id, purged: f.purgedAt !== null })),
    correctionId: t.correctionId,
    corrections: t.employeeId ? await listCorrectionsForLink(t.employeeId, t.correctionId) : [],
  };
}

/** The signed-in person's own tickets, newest first. */
export async function listMyTickets(input: unknown): Promise<TicketPage> {
  const user = await requireUser();
  await authorize(user, "support.create", { ownerUserId: user.id });
  const { page, pageSize } = myTicketsSchema.parse(input);
  const mine = eq(supportTickets.requesterUserId, user.id);
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(supportTickets).where(mine);
  const info = pageInfo(total, page, pageSize);
  const tickets = await db.select().from(supportTickets).where(mine).orderBy(desc(supportTickets.createdAt), desc(supportTickets.number)).limit(info.pageSize).offset(info.offset);
  return { rows: await toRows(tickets), info };
}

/**
 * Where a link in an old notification (`/support?id=`) should lead now: the ticket that request was carried into, if the viewer may see
 * it; else the desk for someone who was following it as a handler; else nowhere (they stay on Support).
 */
export async function oldRequestDestination(oldId: string, mine: boolean): Promise<string | null> {
  const user = await requireUser();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(oldId)) {
    const [t] = await db.select().from(supportTickets).where(and(eq(supportTickets.legacyType, "support"), eq(supportTickets.legacyId, oldId))).limit(1);
    if (t) {
      try {
        await standingOn(db, user, { requesterUserId: t.requesterUserId, employeeId: t.employeeId, route: t.route as Route });
        return `/support/${t.id}`;
      } catch (error) {
        if (!(error instanceof ForbiddenError)) throw error;
      }
    }
  }
  const handles = can(user, "support.handle_desk") || ["all", "team"].includes(String(scopeFor(user, "support.handle")));
  return !mine && handles ? "/support-desk" : null;
}

/** Every ticket (matching the filters) the signed-in person may handle, never their own. Throws when they have no queue at all. */
/** The condition for the tickets this person can handle, or null when there are none. Refuses someone who handles nothing. */
async function handledBy(user: AuthzUser, filters: SQL[]): Promise<SQL | null> {
  const desk = scopeFor(user, "support.handle_desk") === "all";
  const lead = scopeFor(user, "support.handle");
  if (!desk && lead !== "all" && lead !== "team") throw new ForbiddenError("support.handle");
  const routes: SQL[] = [];
  if (desk) routes.push(sql`${supportTickets.route} = 'desk'`);
  if (lead === "all") routes.push(sql`${supportTickets.route} = 'lead'`);
  if (lead === "team") {
    const mine = await timeDownlineEmployeeIds(db, user.id);
    if (mine.length > 0) routes.push(and(eq(supportTickets.route, "lead"), inArray(supportTickets.employeeId, mine))!);
  }
  if (routes.length === 0) return null;
  return and(sql`(${sql.join(routes, sql` or `)})`, ne(supportTickets.requesterUserId, user.id), ...filters)!;
}

/** What deciding "can the named person still handle it" needs from a ticket. */
type Assigned = Pick<Ticket, "id" | "assigneeUserId" | "requesterUserId" | "employeeId" | "route">;

/**
 * Every matching ticket, but only what sorting and deciding who has it need: never the encrypted text, so no list has to be cut short.
 */
function outline(where: SQL) {
  return db
    .select({
      id: supportTickets.id,
      assigneeUserId: supportTickets.assigneeUserId,
      requesterUserId: supportTickets.requesterUserId,
      employeeId: supportTickets.employeeId,
      route: supportTickets.route,
      status: supportTickets.status,
      createdAt: supportTickets.createdAt,
      firstRepliedAt: supportTickets.firstRepliedAt,
      firstReplyDueAt: supportTickets.firstReplyDueAt,
    })
    .from(supportTickets)
    .where(where)
    .orderBy(desc(supportTickets.createdAt));
}

/** The tickets whose named handler can still handle them (a changed lead or a removed flag makes a ticket unassigned again). */
async function stillAssigned(tickets: Assigned[]): Promise<Set<string>> {
  const assigned = tickets.filter((t) => t.assigneeUserId);
  const people = await authzUsers(db, assigned.map((t) => t.assigneeUserId!));
  const chains = await timeChainsByEmployee(db, assigned.flatMap((t) => (t.route === "lead" && t.employeeId ? [t.employeeId] : [])));
  const out = new Set<string>();
  for (const t of assigned) {
    const person = people.get(t.assigneeUserId!);
    if (!person) continue;
    const chain = (t.employeeId ? chains.get(t.employeeId) : undefined) ?? [];
    if (await canHandle(db, person, { requesterUserId: t.requesterUserId, employeeId: t.employeeId, route: t.route as Route }, chain)) out.add(t.id);
  }
  return out;
}

/** The handler queue: overdue first, then the reply due time, then the age. */
export async function listDesk(input: unknown): Promise<TicketPage> {
  const user = await requireUser();
  const { view, category, priority, status, page, pageSize } = deskSchema.parse(input);
  const filters: SQL[] = [status ? eq(supportTickets.status, status) : notInArray(supportTickets.status, ["resolved", "closed"])];
  if (category) filters.push(eq(supportTickets.category, category));
  if (priority) filters.push(eq(supportTickets.priority, priority));
  const mine = await handledBy(user, filters);
  let tickets = mine ? await outline(mine) : [];
  if (view === "mine") tickets = tickets.filter((t) => t.assigneeUserId === user.id);
  if (view === "unassigned") {
    const taken = await stillAssigned(tickets);
    tickets = tickets.filter((t) => !taken.has(t.id));
  }
  const now = new Date();
  const late = (t: (typeof tickets)[number]) => (isOverdue({ status: t.status as Status, firstRepliedAt: t.firstRepliedAt, firstReplyDueAt: t.firstReplyDueAt }, now) ? 0 : 1);
  tickets.sort((a, b) => late(a) - late(b) || a.firstReplyDueAt.getTime() - b.firstReplyDueAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime());
  const paged = paginate(tickets, page, pageSize);
  // Only this page's tickets are read in full, then put back in the queue's order.
  const ids = paged.rows.map((t) => t.id);
  const full = ids.length > 0 ? await db.select().from(supportTickets).where(inArray(supportTickets.id, ids)) : [];
  full.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  return { rows: await toRows(full, now), info: paged.info };
}

/**
 * For the badge and the dashboard: tickets waiting on this handler (theirs or nobody's), and how many of those are overdue. Read on
 * every page, so it takes only the columns it needs (never the encrypted text) and is worked out once per request.
 */
export const countDesk = cache(async (): Promise<{ waiting: number; overdue: number }> => {
  const user = await requireUser();
  const where = await handledBy(user, [inArray(supportTickets.status, ["new", "open"])]);
  if (!where) return { waiting: 0, overdue: 0 };
  const tickets = await outline(where);
  // Only tickets named to someone else need checking; one's own count either way.
  const taken = await stillAssigned(tickets.filter((t) => t.assigneeUserId !== user.id));
  const waiting = tickets.filter((t) => !taken.has(t.id));
  const now = new Date();
  return { waiting: waiting.length, overdue: waiting.filter((t) => isOverdue({ status: t.status as Status, firstRepliedAt: t.firstRepliedAt, firstReplyDueAt: t.firstReplyDueAt }, now)).length };
});

/** Who a ticket can be given to: the people on its route who can actually handle it. */
export async function listAssignable(ticketId: string): Promise<{ userId: string; name: string }[]> {
  const user = await requireUser();
  const t = await ticketById(ticketId);
  const owner = { requesterUserId: t.requesterUserId, employeeId: t.employeeId, route: t.route as Route };
  if (!(await canHandle(db, user, owner))) throw new ForbiddenError("support.handle");
  const chain = t.employeeId ? await timeChainUserIds(db, t.employeeId) : [];
  const candidates = t.route === "lead" ? [...chain, ...(await handlerAudience(db, owner))] : await handlerAudience(db, owner);
  const people = await authzUsers(db, candidates);
  const able: string[] = [];
  for (const person of people.values()) if (await canHandle(db, person, owner, chain)) able.push(person.id);
  const names = await namesOf(db, able);
  return able.map((userId) => ({ userId, name: names.get(userId) ?? "Unknown" })).sort((a, b) => a.name.localeCompare(b.name));
}
