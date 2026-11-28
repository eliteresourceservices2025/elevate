import "server-only";
import { and, eq, inArray, isNotNull, isNull, lt } from "drizzle-orm";
import { db } from "@/lib/db";
import { markEvidencePurged } from "@/modules/attendance/service";
import { BUCKETS, getDocumentStorage } from "@/modules/documents/storage";
import { notify } from "@/modules/notifications/service";
import { AUTO_CLOSE_DAYS, FILE_KEEP_DAYS, ticketRef, type Route } from "./rules";
import { supportTicketEvents, supportTicketFiles, supportTickets } from "./schema";
import { handlersToTell } from "./ticket-service";

// The Support desk's scheduled work (wrapped in src/inngest/functions.ts).

const DAY_MS = 86_400_000;
const BATCH = 200;

/** Every 30 minutes: tell the handler once about a ticket past its reply target, and close tickets resolved a week ago. */
export async function runSupportSweep(now = new Date()): Promise<{ overdue: number; closed: number }> {
  const due = and(inArray(supportTickets.status, ["new", "open"]), isNull(supportTickets.firstRepliedAt), isNull(supportTickets.overdueNotifiedAt), lt(supportTickets.firstReplyDueAt, now));
  let overdue = 0;
  for (const { id } of await db.select({ id: supportTickets.id }).from(supportTickets).where(due).limit(BATCH)) {
    await db.transaction(async (tx) => {
      // Read again under a lock: it may have been answered, or noticed by another run.
      const [t] = await tx.select().from(supportTickets).where(and(eq(supportTickets.id, id), due)).for("update");
      if (!t) return;
      await tx.update(supportTickets).set({ overdueNotifiedAt: now }).where(eq(supportTickets.id, id));
      const targets = await handlersToTell(tx, { requesterUserId: t.requesterUserId, employeeId: t.employeeId, route: t.route as Route, assigneeUserId: t.assigneeUserId });
      await notify(
        tx,
        targets.filter((userId) => userId !== t.requesterUserId).map((userId) => ({ userId, kind: "support.overdue", title: "A support ticket is overdue for a reply", body: ticketRef(t.number), link: `/support-desk/${id}` })),
      );
      overdue += 1;
    });
  }

  const cutoff = new Date(now.getTime() - AUTO_CLOSE_DAYS * DAY_MS);
  const old = and(eq(supportTickets.status, "resolved"), lt(supportTickets.resolvedAt, cutoff));
  let closed = 0;
  for (const { id } of await db.select({ id: supportTickets.id }).from(supportTickets).where(old).limit(BATCH)) {
    await db.transaction(async (tx) => {
      const [done] = await tx.update(supportTickets).set({ status: "closed", closedAt: now, updatedAt: now }).where(and(eq(supportTickets.id, id), old)).returning({ id: supportTickets.id });
      if (!done) return;
      await tx.insert(supportTicketEvents).values({ ticketId: id, actorUserId: null, kind: "status", fromValue: "resolved", toValue: "closed" });
      closed += 1;
    });
  }
  return { overdue, closed };
}

/** Daily: delete uploads never sent (after a day) and screenshots 90 days after the ticket closed (the row stays). */
export async function purgeSupportFiles(now = new Date()): Promise<{ purged: number }> {
  const storage = getDocumentStorage();
  // Delete the rows first, checking again that each is still unattached (a ticket may be taking it right now), then the files. One
  // transaction, so a storage failure keeps the rows for the next run.
  const unsent = and(isNull(supportTicketFiles.ticketId), lt(supportTicketFiles.createdAt, new Date(now.getTime() - DAY_MS)));
  const orphans = await db.transaction(async (tx) => {
    const batch = tx.select({ id: supportTicketFiles.id }).from(supportTicketFiles).where(unsent).limit(500);
    const gone = await tx.delete(supportTicketFiles).where(and(inArray(supportTicketFiles.id, batch), unsent)).returning({ path: supportTicketFiles.storagePath });
    if (gone.length > 0) await storage.remove(BUCKETS.support, gone.map((o) => o.path));
    return gone;
  });

  const old = await db
    .select({ id: supportTicketFiles.id, path: supportTicketFiles.storagePath, bucket: supportTicketFiles.bucket })
    .from(supportTicketFiles)
    .innerJoin(supportTickets, eq(supportTickets.id, supportTicketFiles.ticketId))
    .where(and(isNull(supportTicketFiles.purgedAt), isNotNull(supportTickets.closedAt), lt(supportTickets.closedAt, new Date(now.getTime() - FILE_KEEP_DAYS * DAY_MS))))
    .limit(500);
  // Screenshots carried over from the old technical issue reports still sit in the people bucket.
  for (const [bucket, name] of [[BUCKETS.support, "support-files"], [BUCKETS.employee, "employee-docs"]] as const) {
    const paths = old.filter((o) => o.bucket === name).map((o) => o.path);
    if (paths.length > 0) await storage.remove(bucket, paths);
  }
  await markEvidencePurged(old.filter((o) => o.bucket === "employee-docs").map((o) => o.path), now);
  if (old.length > 0) await db.update(supportTicketFiles).set({ purgedAt: now }).where(inArray(supportTicketFiles.id, old.map((o) => o.id)));
  return { purged: orphans.length + old.length };
}
