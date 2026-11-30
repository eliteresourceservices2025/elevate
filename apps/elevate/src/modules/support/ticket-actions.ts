"use server";

import { createHash, randomUUID } from "node:crypto";
import { differenceInCalendarDays, parseISO } from "date-fns";
import { and, eq, isNull, ne, notInArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { ForbiddenError, authorize } from "@/lib/authz";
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
import { CATEGORY_INFO, MAX_FILE_BYTES, MAX_UNRESOLVED, MAX_WAITING_UPLOADS, WORK_DATE_MAX_DAYS, defaultPriority, needsWorkDate, replyDueAt, routeFor, statusAfterRequesterReply, ticketRef, type Category, type Priority, type Route, type Status, STALE_UPLOAD } from "./rules";
import { supportTicketEvents, supportTicketFiles, supportTicketMessages, supportTickets } from "./schema";
import { authzUsers, bodyContext, canHandle, handlerAudience, handlersToTell, messageContext, readTargets, standingOn, subjectContext } from "./ticket-service";
import { createTicketSchema, linkCorrectionSchema, replySchema, ticketFileSchema, ticketRefSchema, ticketUploadSchema, updateTicketSchema } from "./ticket-validators";

// The Support desk. Subjects and descriptions are encrypted; notifications and the audit log carry ids and labels only.

const first = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? "Check the form and try again.";
const BAD_FILE = "A screenshot could not be used. Use a JPG or PNG under 5 MB and add it again.";
const CLOSED = "This ticket is closed. Open a new one.";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The ticket, locked for the rest of the transaction. A missing one reads the same as one you may not see. */
async function lockTicket(tx: Tx, id: string) {
  const [ticket] = await tx.select().from(supportTickets).where(eq(supportTickets.id, id)).for("update");
  if (!ticket) throw new ForbiddenError("support.handle");
  return { ...ticket, route: ticket.route as Route, status: ticket.status as Status };
}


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
    // Counted only once the ticket is otherwise acceptable, so a mistake in the form does not use up the hour.
    if (!(await allowRequest("support", actor.id))) return fail("You have sent several tickets in the last hour. Please wait a little.");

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
        if (!file) throw new ActionFailure(STALE_UPLOAD);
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

/**
 * A reply from the person or a handler, or a handler's internal note (which the person never sees: it is not notified, counted or
 * shown to them, and does not count as a first reply).
 */
export async function replyToTicket(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    const parsed = replySchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { ticketId, body, internal } = parsed.data;
    if (!(await allowRequest("reportMessage", actor.id))) return fail("You have sent several messages. Please wait a few minutes.");
    await db.transaction(async (tx) => {
      const ticket = await lockTicket(tx, ticketId);
      const standing = await standingOn(tx, actor, ticket);
      if (internal && standing !== "handler") throw new ForbiddenError("support.handle");
      if (ticket.status === "closed") throw new ActionFailure(CLOSED);

      const now = new Date();
      const messageId = randomUUID();
      await tx.insert(supportTicketMessages).values({ id: messageId, ticketId, authorUserId: actor.id, kind: internal ? "internal_note" : "reply", bodyEnc: fieldCrypto().encrypt(body, messageContext(ticketId, messageId)), createdAt: now });
      const status: Status = standing === "requester" ? statusAfterRequesterReply(ticket.status)! : !internal && ticket.status === "new" ? "open" : ticket.status;
      await tx
        .update(supportTickets)
        .set({
          status,
          resolvedAt: status === "resolved" ? ticket.resolvedAt : null,
          firstRepliedAt: standing === "handler" && !internal ? (ticket.firstRepliedAt ?? now) : ticket.firstRepliedAt,
          updatedAt: now,
        })
        .where(eq(supportTickets.id, ticketId));
      if (status !== ticket.status) await tx.insert(supportTicketEvents).values({ ticketId, actorUserId: actor.id, kind: "status", fromValue: ticket.status, toValue: status });
      await writeAudit({ actor, action: "support.reply", targetType: "support_ticket", targetId: ticketId, metadata: { messageId, by: standing, internal } }, tx);

      if (internal) return;
      const forHandler = standing === "requester";
      const targets = (forHandler ? await handlersToTell(tx, ticket) : [ticket.requesterUserId]).filter((userId) => userId !== actor.id);
      await notify(
        tx,
        targets.map((userId) => ({
          userId,
          kind: "support.reply",
          title: forHandler ? "New reply on a support ticket" : "New reply on your support ticket",
          body: ticketRef(ticket.number),
          link: forHandler ? `/support-desk/${ticketId}` : `/support/${ticketId}`,
        })),
      );
    });
    refresh();
    return { ok: true, data: undefined };
  });
}

/** A handler sets the status, priority, category or handler. A category change re-routes the ticket and clears the handler. */
export async function updateTicket(input: unknown): Promise<ActionResult<{ stillYours: boolean }>> {
  const actor = await requireUser();
  return runAction(async () => {
    const parsed = updateTicketSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { ticketId, status, priority, category, assigneeUserId } = parsed.data;
    // False when the change moved the ticket out of this person's reach, so the page can leave it.
    let stillYours = true;
    await db.transaction(async (tx) => {
      const ticket = await lockTicket(tx, ticketId);
      if (!(await canHandle(tx, actor, ticket))) throw new ForbiddenError("support.handle");
      if (ticket.status === "closed") throw new ActionFailure(CLOSED);

      const now = new Date();
      const set: Partial<typeof supportTickets.$inferInsert> = { updatedAt: now };
      const events: (typeof supportTicketEvents.$inferInsert)[] = [];
      const event = (kind: string, fromValue: string | null, toValue: string | null) => events.push({ ticketId, actorUserId: actor.id, kind, fromValue, toValue });
      let route: Route = ticket.route;
      let assignee = ticket.assigneeUserId;

      if (category && category !== ticket.category) {
        set.category = category;
        event("category", ticket.category, category);
        route = routeFor(category as Category);
        set.route = route;
        if (assignee) {
          event("assignee", assignee, null);
          assignee = null;
          set.assigneeUserId = null;
        }
      }
      if (priority && priority !== ticket.priority) {
        set.priority = priority;
        event("priority", ticket.priority, priority);
        if (!ticket.firstRepliedAt) {
          const due = replyDueAt(ticket.createdAt, priority as Priority, await readTargets(tx));
          set.firstReplyDueAt = due;
          if (due > now) set.overdueNotifiedAt = null;
        }
      }
      if (assigneeUserId !== undefined && assigneeUserId !== assignee) {
        if (assigneeUserId) {
          const person = (await authzUsers(tx, [assigneeUserId])).get(assigneeUserId);
          if (!person || !(await canHandle(tx, person, { ...ticket, route }))) throw new ActionFailure("That person cannot handle this ticket.");
        }
        event("assignee", assignee, assigneeUserId);
        assignee = assigneeUserId;
        set.assigneeUserId = assigneeUserId;
      }
      if (status && status !== ticket.status) {
        if (status === "waiting_on_requester" && !ticket.firstRepliedAt) throw new ActionFailure("Send a reply first, so the person knows what you need.");
        set.status = status;
        set.resolvedAt = status === "resolved" ? now : null;
        event("status", ticket.status, status);
      }
      if (events.length === 0) return;

      await tx.update(supportTickets).set(set).where(eq(supportTickets.id, ticketId));
      await tx.insert(supportTicketEvents).values(events);
      await writeAudit({ actor, action: "support.ticket_update", targetType: "support_ticket", targetId: ticketId, metadata: { changed: events.map((e) => e.kind) } }, tx);

      const ref = ticketRef(ticket.number);
      const told: { userId: string; kind: string; title: string; body: string; link: string }[] = [];
      if (set.assigneeUserId && set.assigneeUserId !== actor.id) told.push({ userId: set.assigneeUserId, kind: "support.assigned", title: "A support ticket was assigned to you", body: ref, link: `/support-desk/${ticketId}` });
      if (route !== ticket.route) {
        const audience = await handlerAudience(tx, { route, employeeId: ticket.employeeId });
        for (const userId of audience.filter((u) => u !== actor.id && u !== ticket.requesterUserId))
          told.push({ userId, kind: "support.new", title: "A support ticket was moved to your queue", body: ref, link: `/support-desk/${ticketId}` });
      }
      if (set.status === "waiting_on_requester" || set.status === "resolved")
        told.push({ userId: ticket.requesterUserId, kind: "support.status", title: set.status === "resolved" ? "Your support ticket was resolved" : "Your support ticket is waiting on you", body: ref, link: `/support/${ticketId}` });
      await notify(tx, told);
      if (route !== ticket.route) stillYours = await canHandle(tx, actor, { ...ticket, route });
    });
    // Re-rendering a page the person may no longer open would show "not found" before the browser could leave it.
    if (stillYours) refresh();
    return { ok: true, data: { stillYours } };
  });
}

/** The person says it is fixed. */
export async function resolveOwnTicket(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    const parsed = ticketRefSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { ticketId } = parsed.data;
    await db.transaction(async (tx) => {
      const ticket = await lockTicket(tx, ticketId);
      await authorize(actor, "support.create", { ownerUserId: ticket.requesterUserId });
      if (ticket.status === "resolved" || ticket.status === "closed") throw new ActionFailure("That ticket is already resolved.");
      const now = new Date();
      await tx.update(supportTickets).set({ status: "resolved", resolvedAt: now, updatedAt: now }).where(eq(supportTickets.id, ticketId));
      await tx.insert(supportTicketEvents).values({ ticketId, actorUserId: actor.id, kind: "status", fromValue: ticket.status, toValue: "resolved" });
      await writeAudit({ actor, action: "support.ticket_resolve_own", targetType: "support_ticket", targetId: ticketId }, tx);
      const targets = (await handlersToTell(tx, ticket)).filter((userId) => userId !== actor.id);
      await notify(tx, targets.map((userId) => ({ userId, kind: "support.status", title: "A support ticket was marked fixed by the person", body: ticketRef(ticket.number), link: `/support-desk/${ticketId}` })));
    });
    refresh();
    return { ok: true, data: undefined };
  });
}

/** Links (or unlinks) the time correction a ticket is about. The correction keeps its own approval; the ticket never changes hours. */
export async function linkCorrection(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    const parsed = linkCorrectionSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { ticketId, correctionId } = parsed.data;
    await db.transaction(async (tx) => {
      const ticket = await lockTicket(tx, ticketId);
      if (!(await canHandle(tx, actor, ticket))) throw new ForbiddenError("support.handle");
      if (ticket.status === "closed") throw new ActionFailure(CLOSED);
      if (correctionId) {
        const found = (await tx.execute(sql`select 1 from time.clock_corrections where id = ${correctionId} and employee_id = ${ticket.employeeId}`)) as unknown as unknown[];
        if (found.length === 0) throw new ActionFailure("That correction is not for this person.");
      }
      if (correctionId === ticket.correctionId) return;
      await tx.update(supportTickets).set({ correctionId, updatedAt: new Date() }).where(eq(supportTickets.id, ticketId));
      await tx.insert(supportTicketEvents).values({ ticketId, actorUserId: actor.id, kind: "correction", fromValue: ticket.correctionId, toValue: correctionId });
      await writeAudit({ actor, action: "support.ticket_link_correction", targetType: "support_ticket", targetId: ticketId, metadata: { correctionId } }, tx);
    });
    refresh();
    return { ok: true, data: undefined };
  });
}

/** A 60-second link to one screenshot, for the people on the ticket. Every open is audited. */
export async function openTicketFile(input: unknown): Promise<ActionResult<{ url: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    const parsed = ticketFileSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    if (!(await allowRequest("download", actor.id))) return fail("Too many downloads. Wait a few minutes and try again.");
    const [found] = await db
      .select({ file: supportTicketFiles, ticket: supportTickets })
      .from(supportTicketFiles)
      .innerJoin(supportTickets, eq(supportTickets.id, supportTicketFiles.ticketId))
      .where(eq(supportTicketFiles.id, parsed.data.fileId))
      .limit(1);
    if (!found) throw new ForbiddenError("support.handle");
    await standingOn(db, actor, { ...found.ticket, route: found.ticket.route as Route });
    if (found.file.purgedAt) return fail("That screenshot is no longer available.");
    const bucket = found.file.bucket === "employee-docs" ? BUCKETS.employee : BUCKETS.support;
    const url = await getDocumentStorage().createSignedDownload(bucket, found.file.storagePath, 60, `screenshot.${found.file.mime === "image/png" ? "png" : "jpg"}`);
    await writeAudit({ actor, action: "support.file_open", targetType: "support_ticket", targetId: found.ticket.id, metadata: { fileId: found.file.id } });
    return { ok: true, data: { url } };
  });
}
