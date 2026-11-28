import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { ForbiddenError, can, type AuthzUser } from "@/lib/authz";
import type { db as database } from "@/lib/db";
import { isRoleSlug } from "@/lib/roles";
import { userRoles, users } from "@/modules/core/schema";
import { hrUserIds } from "@/modules/notifications/service";
import { timeChainUserIds, timeNoticeUserIds } from "@/modules/org/service";
import { DEFAULT_TARGET_HOURS, type Priority, type Route } from "./rules";
import { supportSettings } from "./schema";

// Helpers for the Support desk. Server-only (not actions): callers authorize first.

type Executor = Pick<typeof database, "select" | "selectDistinct" | "execute">;

export const subjectContext = (ticketId: string) => `support_ticket:${ticketId}:subject`;
export const bodyContext = (ticketId: string) => `support_ticket:${ticketId}:body`;
export const messageContext = (ticketId: string, messageId: string) => `support_ticket_message:${ticketId}:${messageId}`;

/** The people a Super Admin picked for the desk's own queue (active accounts). */
export async function supportAgentIds(executor: Executor): Promise<string[]> {
  const rows = await executor.select({ id: users.id }).from(users).where(and(eq(users.isSupportAgent, true), eq(users.isGuest, false), isNull(users.archivedAt)));
  return rows.map((r) => r.id);
}

/** Of these accounts, the ones whose role lets them handle a lead-routed ticket (so a notice never leads to a page they cannot open). */
async function canLead(executor: Executor, userIds: string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const rows = await executor
    .selectDistinct({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(and(inArray(users.id, userIds), inArray(userRoles.roleSlug, ["team_lead", "hr_admin", "super_admin"]), isNull(users.archivedAt)));
  return rows.map((r) => r.id);
}

/** Who looks after a ticket on this route: the lead (attendance lead first) or the support agents, and HR either way. */
export async function handlerAudience(executor: Executor, ticket: { route: Route; employeeId: string | null }): Promise<string[]> {
  const mine =
    ticket.route === "desk"
      ? await supportAgentIds(executor)
      : ticket.employeeId
        ? await canLead(executor, await timeNoticeUserIds(executor as never, ticket.employeeId))
        : [];
  return [...new Set([...mine, ...(await hrUserIds())])];
}

/** The first-reply targets in hours (the defaults until HR changes them). */
export async function readTargets(executor: Executor): Promise<Record<Priority, number>> {
  const [row] = await executor.select().from(supportSettings).where(eq(supportSettings.id, 1)).limit(1);
  if (!row) return DEFAULT_TARGET_HOURS;
  return { low: row.lowHours, normal: row.normalHours, high: row.highHours, urgent: row.urgentHours };
}

/** The parts of a ticket that decide who may touch it. */
export type TicketOwner = { requesterUserId: string; employeeId: string | null; route: Route };

/** Whether this person may work the ticket as a handler. Nobody handles their own ticket. */
export async function canHandle(executor: Executor, user: AuthzUser, ticket: TicketOwner, chain?: readonly string[]): Promise<boolean> {
  if (ticket.requesterUserId === user.id) return false;
  if (ticket.route === "desk") return can(user, "support.handle_desk");
  const managerChainUserIds = chain ?? (ticket.employeeId ? await timeChainUserIds(executor as never, ticket.employeeId) : []);
  return can(user, "support.handle", { ownerUserId: ticket.requesterUserId, managerChainUserIds });
}

/** What the viewer is on this ticket, or ForbiddenError when they are neither the person nor a handler. */
export async function standingOn(executor: Executor, actor: AuthzUser, ticket: TicketOwner): Promise<"requester" | "handler"> {
  if (ticket.requesterUserId === actor.id && can(actor, "support.create", { ownerUserId: ticket.requesterUserId })) return "requester";
  if (await canHandle(executor, actor, ticket)) return "handler";
  throw new ForbiddenError("support.handle");
}

/** Accounts as the permission check sees them, for judging who else could handle a ticket (assigning, the unassigned view). */
export async function authzUsers(executor: Executor, userIds: readonly string[]): Promise<Map<string, AuthzUser>> {
  const out = new Map<string, AuthzUser>();
  if (userIds.length === 0) return out;
  const ids = [...new Set(userIds)];
  const accounts = await executor
    .select({ id: users.id, isSupportAgent: users.isSupportAgent })
    .from(users)
    .where(and(inArray(users.id, ids), eq(users.isGuest, false), isNull(users.archivedAt)));
  const roles = await executor.select({ userId: userRoles.userId, slug: userRoles.roleSlug }).from(userRoles).where(inArray(userRoles.userId, ids));
  for (const a of accounts) out.set(a.id, { id: a.id, isSupportAgent: a.isSupportAgent, roles: roles.filter((r) => r.userId === a.id).map((r) => r.slug).filter(isRoleSlug) });
  return out;
}

/** Display names by sign-in account: the people record's name, else the email. */
export async function namesOf(executor: Executor, userIds: readonly (string | null)[]): Promise<Map<string, string>> {
  const ids = [...new Set(userIds.filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return new Map();
  const rows = (await executor.execute(sql`
    select u.id::text as id, coalesce(nullif(trim(coalesce(nullif(trim(e.preferred_name), ''), e.legal_first_name) || ' ' || e.legal_last_name), ''), u.email) as name
    from core.users u left join core.employees e on e.user_id = u.id
    where u.id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`)) as unknown as { id: string; name: string }[];
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** The named handler if they can still handle it, else everyone who looks after the route. */
export async function handlersToTell(executor: Executor, ticket: TicketOwner & { assigneeUserId: string | null }): Promise<string[]> {
  if (ticket.assigneeUserId) {
    const user = (await authzUsers(executor, [ticket.assigneeUserId])).get(ticket.assigneeUserId);
    if (user && (await canHandle(executor, user, ticket))) return [user.id];
  }
  return handlerAudience(executor, ticket);
}
