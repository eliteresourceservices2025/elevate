"use server";

import { createHash, randomUUID } from "node:crypto";
import { differenceInCalendarDays, parseISO } from "date-fns";
import { and, eq, isNull, ne, notInArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { fieldCrypto } from "@/lib/crypto";
import { db } from "@/lib/db";
import { allowRequest } from "@/lib/rate-limit";
import { ActionFailure, fail, runAction, type ActionResult } from "@/lib/run-action";
import { DEFAULT_TIMEZONE, formatInZone } from "@/lib/time";
import { imageType, prefsFor } from "@/modules/attendance/service";
import { writeAudit } from "@/modules/audit/write";
import { BUCKETS, getDocumentStorage } from "@/modules/documents/storage";
import { notify } from "@/modules/notifications/service";
import { employees } from "@/modules/people/schema";
import { CATEGORY_INFO, MAX_FILE_BYTES, MAX_UNRESOLVED, MAX_WAITING_UPLOADS, WORK_DATE_MAX_DAYS, defaultPriority, needsWorkDate, replyDueAt, routeFor, ticketRef } from "./rules";
import { supportTicketEvents, supportTicketFiles, supportTickets } from "./schema";
import { bodyContext, handlerAudience, readTargets, subjectContext } from "./ticket-service";
import { createTicketSchema, ticketUploadSchema } from "./ticket-validators";

// The Support desk. Subjects and descriptions are encrypted; notifications and the audit log carry ids and labels only.

const first = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? "Check the form and try again.";
const BAD_FILE = "A screenshot could not be used. Use a JPG or PNG under 5 MB and add it again.";

function refresh() {
  revalidatePath("/support");
  revalidatePath("/support-desk");
}

/** A one-time ticket for the browser to upload one screenshot straight to private storage. */
export async function requestTicketUpload(input: unknown): Promise<ActionResult<{ id: string; path: string; token: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "support.create", { ownerUserId: actor.id });
    const parsed = ticketUploadSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    if (!(await allowRequest("upload", actor.id))) return fail("Too many uploads. Wait a few minutes and try again.");
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(supportTicketFiles)
      .where(and(eq(supportTicketFiles.uploadedBy, actor.id), isNull(supportTicketFiles.ticketId), isNull(supportTicketFiles.purgedAt)));
    if (n >= MAX_WAITING_UPLOADS) return fail("You have unused screenshots waiting. Send your ticket first, or try again tomorrow.");
    const path = `tickets/${actor.id}/${randomUUID()}.${parsed.data.mime === "image/png" ? "png" : "jpg"}`;
    const { token } = await getDocumentStorage().createSignedUpload(BUCKETS.support, path);
    const [row] = await db.insert(supportTicketFiles).values({ uploadedBy: actor.id, storagePath: path, mime: parsed.data.mime }).returning({ id: supportTicketFiles.id });
    return { ok: true, data: { id: row.id, path, token } };
  });
}

/**
 * Files a ticket. Everything or nothing: a screenshot that is not the person's, already used or not really a picture refuses the whole
 * ticket. The people who look after that route are told, with the category only.
 */
export async function createTicket(input: unknown): Promise<ActionResult<{ id: string; ref: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "support.create", { ownerUserId: actor.id });
    const parsed = createTicketSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { category, subject, details } = parsed.data;
    const workDate = needsWorkDate(category) ? parsed.data.workDate! : null;
    const fileIds = [...new Set(parsed.data.fileIds)];
    if (!(await allowRequest("support", actor.id))) return fail("You have sent several tickets in the last hour. Please wait a little.");

    const [person] = await db
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.userId, actor.id), isNull(employees.archivedAt), ne(employees.status, "separated")))
      .limit(1);
    if (workDate) {
      const zone = person ? (await prefsFor(db, person.id)).zone : DEFAULT_TIMEZONE;
      const age = differenceInCalendarDays(parseISO(formatInZone(new Date(), zone, "yyyy-MM-dd")), parseISO(workDate));
      if (age < 0) return fail("That day is in the future.");
      if (age > WORK_DATE_MAX_DAYS) return fail(`Choose a day within the last ${WORK_DATE_MAX_DAYS} days.`);
    }

    const id = randomUUID();
    const route = routeFor(category);
    const priority = defaultPriority(category);
    const employeeId = person?.id ?? null;
    const number = await db.transaction(async (tx) => {
      // One filing at a time per person, so two quick submits cannot pass the limit together.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`support:${actor.id}`}))`);
      const [{ n }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(supportTickets)
        .where(and(eq(supportTickets.requesterUserId, actor.id), notInArray(supportTickets.status, ["resolved", "closed"])));
      if (n >= MAX_UNRESOLVED) throw new ActionFailure(`You already have ${MAX_UNRESOLVED} tickets open. They will be answered soon.`);

      const verified: { id: string; sizeBytes: number; sha256: string }[] = [];
      for (const fileId of fileIds) {
        const [file] = await tx
          .select()
          .from(supportTicketFiles)
          .where(and(eq(supportTicketFiles.id, fileId), eq(supportTicketFiles.uploadedBy, actor.id), isNull(supportTicketFiles.ticketId), isNull(supportTicketFiles.purgedAt)))
          .for("update");
        if (!file) throw new ActionFailure("One of the screenshots is not valid. Add it again.");
        const bytes = await getDocumentStorage().read(BUCKETS.support, file.storagePath);
        if (!bytes || imageType(bytes) !== file.mime || bytes.length > MAX_FILE_BYTES) throw new ActionFailure(BAD_FILE);
        verified.push({ id: file.id, sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
      }

      const now = new Date();
      const [row] = await tx
        .insert(supportTickets)
        .values({
          id,
          requesterUserId: actor.id,
          employeeId,
          category,
          route,
          priority,
          subjectEnc: fieldCrypto().encrypt(subject, subjectContext(id)),
          bodyEnc: fieldCrypto().encrypt(details, bodyContext(id)),
          workDate,
          firstReplyDueAt: replyDueAt(now, priority, await readTargets(tx)),
          createdAt: now,
          updatedAt: now,
        })
        .returning({ number: supportTickets.number });
      await tx.insert(supportTicketEvents).values({ ticketId: id, actorUserId: actor.id, kind: "created", toValue: category });
      for (const file of verified) await tx.update(supportTicketFiles).set({ ticketId: id, sizeBytes: file.sizeBytes, sha256: file.sha256 }).where(eq(supportTicketFiles.id, file.id));
      await writeAudit({ actor, action: "support.ticket_create", targetType: "support_ticket", targetId: id, metadata: { category, route, screenshots: verified.length } }, tx);
      const audience = (await handlerAudience(tx, { route, employeeId })).filter((userId) => userId !== actor.id);
      await notify(tx, audience.map((userId) => ({ userId, kind: "support.new", title: "New support ticket", body: CATEGORY_INFO[category].label, link: `/support-desk/${id}` })));
      return row.number;
    });
    refresh();
    return { ok: true, data: { id, ref: ticketRef(number) } };
  });
}
