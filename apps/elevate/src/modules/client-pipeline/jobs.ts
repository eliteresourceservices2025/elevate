import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { PERMISSIONS } from "@/lib/authz";
import { db } from "@/lib/db";
import { userRoles, users } from "@/modules/core/schema";
import { notify, type NewNotification } from "@/modules/notifications/service";
import { STUCK_DAYS } from "./constants";
import { clientDealStatusHistory, clientDeals, clientPipelineImportBatches as b, clientProspects } from "./schema";

// The daily follow-up reminders (job "client-pipeline-follow-ups", 6:45 AM company time). A deal whose follow-up date has come gets one
// notice for that date, sent to whoever set the date; a deal waiting for its contract more than STUCK_DAYS days with no follow-up date
// gets one notice per status, sent to whoever recorded that status. When that person no longer holds the pipeline, every current editor
// is told instead. A notice names the business and links to its page; never a note.

const OPEN = sql`${clientDeals.status} not in ('placed','no_longer_interested')`;

/** Live accounts whose role grants `clientpipeline.edit`. */
async function editors(): Promise<string[]> {
  const roles = Object.keys(PERMISSIONS["clientpipeline.edit"].roles);
  const rows = await db
    .selectDistinct({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(and(inArray(userRoles.roleSlug, roles as never[]), isNull(users.archivedAt), eq(users.isGuest, false)));
  return rows.map((r) => r.id);
}

export async function runPipelineFollowUps(today: string): Promise<{ due: number; stuck: number; notices: number }> {
  const allowed = await editors();
  const allowedSet = new Set(allowed);
  const to = (preferred: string | null) => (preferred && allowedSet.has(preferred) ? [preferred] : allowed);
  const stuckBefore = new Date(Date.parse(`${today}T00:00:00Z`) - STUCK_DAYS * 86_400_000).toISOString().slice(0, 10);

  const due = await db
    .select({ id: clientDeals.id, prospectId: clientDeals.prospectId, date: clientDeals.nextFollowUpDate, setBy: clientDeals.followUpSetBy, name: clientProspects.businessName, role: clientDeals.roleTitle })
    .from(clientDeals)
    .innerJoin(clientProspects, eq(clientProspects.id, clientDeals.prospectId))
    .where(
      and(
        isNull(clientDeals.archivedAt),
        isNull(clientProspects.archivedAt),
        OPEN,
        sql`${clientDeals.nextFollowUpDate} <= ${today}`,
        sql`${clientDeals.followUpNotifiedFor} is distinct from ${clientDeals.nextFollowUpDate}`,
      ),
    )
    .limit(500);

  const stuck = await db
    .select({
      id: clientDeals.id,
      prospectId: clientDeals.prospectId,
      name: clientProspects.businessName,
      role: clientDeals.roleTitle,
      recordedBy: sql<string | null>`(select h.recorded_by from ${clientDealStatusHistory} h where h.deal_id = ${clientDeals.id} order by h.created_at desc limit 1)`,
    })
    .from(clientDeals)
    .innerJoin(clientProspects, eq(clientProspects.id, clientDeals.prospectId))
    .where(
      and(
        isNull(clientDeals.archivedAt),
        isNull(clientProspects.archivedAt),
        eq(clientDeals.status, "waiting_for_contract"),
        isNull(clientDeals.nextFollowUpDate),
        isNull(clientDeals.stuckNotifiedAt),
        sql`${clientDeals.statusOn} < ${stuckBefore}`,
      ),
    )
    .limit(500);

  let notices = 0;
  for (const d of due) {
    const items: NewNotification[] = to(d.setBy).map((userId) => ({ userId, kind: "clientpipeline.follow_up", title: `Follow up with ${d.name}`, body: `The follow-up date for "${d.role}" has come.`, link: `/client-pipeline/${d.prospectId}` }));
    await db.transaction(async (tx) => {
      // Marked first, in the same transaction: a retried run never sends the same notice twice.
      const marked = await tx
        .update(clientDeals)
        .set({ followUpNotifiedFor: d.date })
        .where(and(eq(clientDeals.id, d.id), sql`${clientDeals.followUpNotifiedFor} is distinct from ${d.date}`))
        .returning({ id: clientDeals.id });
      if (marked.length === 0) return;
      await notify(tx, items);
      notices += items.length;
    });
  }
  for (const d of stuck) {
    const items: NewNotification[] = to(d.recordedBy).map((userId) => ({ userId, kind: "clientpipeline.stuck", title: `${d.name}: still waiting for the contract`, body: `"${d.role}" has waited more than ${STUCK_DAYS} days. Follow up or set a follow-up date.`, link: `/client-pipeline/${d.prospectId}` }));
    await db.transaction(async (tx) => {
      const marked = await tx.update(clientDeals).set({ stuckNotifiedAt: new Date() }).where(and(eq(clientDeals.id, d.id), isNull(clientDeals.stuckNotifiedAt))).returning({ id: clientDeals.id });
      if (marked.length === 0) return;
      await notify(tx, items);
      notices += items.length;
    });
  }
  return { due: due.length, stuck: stuck.length, notices };
}

/** Removes the rows of import previews nobody applied or discarded within 14 days (the counts stay). */
export async function purgeStalePipelineImports(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - 14 * 86_400_000);
  const rows = await db
    .update(b)
    .set({ payloadEnc: null, status: "discarded", discardedAt: now })
    .where(and(eq(b.status, "preview"), sql`${b.createdAt} < ${cutoff}`))
    .returning({ id: b.id });
  return rows.length;
}
