import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { db as database } from "@/lib/db";
import { userRoles, users } from "@/modules/core/schema";
import { hrUserIds } from "@/modules/notifications/service";
import { timeNoticeUserIds } from "@/modules/org/service";
import { DEFAULT_TARGET_HOURS, type Priority, type Route } from "./rules";
import { supportSettings } from "./schema";

// Helpers for the Support desk. Server-only (not actions): callers authorize first.

type Executor = Pick<typeof database, "select" | "execute">;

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
export async function handlerAudience(executor: Executor & Pick<typeof database, "selectDistinct">, ticket: { route: Route; employeeId: string | null }): Promise<string[]> {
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
