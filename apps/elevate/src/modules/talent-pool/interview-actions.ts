"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { ActionFailure, fail, runAction, type ActionResult } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import { clients } from "@/modules/people/schema";
import { POOL_EVENT_KIND_LABELS, eventTimeProblem, followUpDayProblem, isOpenOutcome, outcomesFor, type PoolEventKind, type PoolOutcome } from "./constants";
import { isInterviewer, viewerZone } from "./interviews";
import { poolEventHistory, poolEvents, poolFollowUps } from "./schema";
import { lockLiveApplicant, type Tx } from "./service";
import { resolveTypedTime } from "./time-input";
import { eventSchema, followUpSchema, outcomeSchema } from "./validators";

// Interviews, system checks and follow-ups for people in the pool (docs/modules/talent-pool.md, phase 3). Every export here is a
// public endpoint: requireUser() first, then authorize("pool.interview"), then Zod. Audit rows carry ids, kinds, outcomes and
// which fields are filled, never a remark, note, place or name.

const first = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? "Check the form and try again.";
const EVENT_NOT_FOUND = "That interview was not found.";
const FINISHED = "This one is finished. Schedule a new one instead.";
const refresh = (applicantId: string) => {
  revalidatePath("/talent-pool");
  revalidatePath("/talent-pool/interviews");
  revalidatePath(`/talent-pool/${applicantId}`);
};
const filled = (v: unknown) => (v === undefined || v === null || v === "" ? "empty" : "set");

type EventFields = { startsAt: Date; minutes: number; interviewerUserId: string | null; clientId: string | null; location: string | null };

/** Checks the people and client named on an event (inside the transaction) and turns the typed time into an instant. */
async function eventFields(tx: Tx, actorId: string, v: { startsAt: string; minutes: number; interviewerUserId?: string; clientId?: string; location?: string }, existing?: Date): Promise<EventFields> {
  const startsAt = resolveTypedTime(v.startsAt, await viewerZone(actorId), existing);
  if (!startsAt) throw new ActionFailure("That time does not exist in your time zone (the clocks change). Choose another.");
  const problem = eventTimeProblem(startsAt);
  if (problem) throw new ActionFailure(problem);
  if (v.interviewerUserId && !(await isInterviewer(tx, v.interviewerUserId))) throw new ActionFailure("Choose someone who does interviews.");
  if (v.clientId) {
    const [c] = await tx.select({ id: clients.id }).from(clients).where(and(eq(clients.id, v.clientId), isNull(clients.archivedAt)));
    if (!c) throw new ActionFailure("That client was not found.");
  }
  return { startsAt, minutes: v.minutes, interviewerUserId: v.interviewerUserId ?? null, clientId: v.clientId ?? null, location: v.location ?? null };
}

const auditFields = (f: EventFields) => ({ startsAt: f.startsAt.toISOString(), minutes: f.minutes, interviewerUserId: f.interviewerUserId, clientId: f.clientId, location: filled(f.location) });

export async function scheduleEvent(input: unknown): Promise<ActionResult<{ id: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.interview");
    const parsed = eventSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const v = parsed.data;
    if (v.id) return fail("Use the edit form to change it.");
    const id = await db.transaction(async (tx) => {
      const a = await lockLiveApplicant(tx, v.applicantId);
      const fields = await eventFields(tx, actor.id, v);
      const [created] = await tx
        .insert(poolEvents)
        .values({ applicantId: a.id, kind: v.kind, ...fields, createdBy: actor.id })
        .returning({ id: poolEvents.id });
      await writeAudit({ actor, action: "pool.event_create", targetType: "pool_event", targetId: created.id, after: { applicantId: a.id, kind: v.kind, ...auditFields(fields) } }, tx);
      return created.id;
    });
    refresh(v.applicantId);
    return { ok: true, data: { id } };
  });
}

/** Changes the time, length, interviewer, client or place of an event that is still open. Its person and kind never change. */
export async function updateEvent(input: unknown): Promise<ActionResult<{ id: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.interview");
    const parsed = eventSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const v = parsed.data;
    if (!v.id) return fail(EVENT_NOT_FOUND);
    const eventId = v.id;
    const applicantId = await db.transaction(async (tx) => {
      const e = await lockEvent(tx, eventId);
      if (e.applicantId !== v.applicantId || e.kind !== v.kind) throw new ActionFailure(EVENT_NOT_FOUND);
      if (!isOpenOutcome(e.outcome as PoolOutcome)) throw new ActionFailure(FINISHED);
      // The form showed the stored time in the viewer's zone; unchanged text keeps the stored instant exactly.
      const fields = await eventFields(tx, actor.id, v, e.startsAt);
      await tx
        .update(poolEvents)
        .set({ ...fields, updatedAt: new Date() })
        .where(eq(poolEvents.id, e.id));
      await writeAudit({ actor, action: "pool.event_update", targetType: "pool_event", targetId: e.id, after: { applicantId: e.applicantId, kind: e.kind, ...auditFields(fields) } }, tx);
      return e.applicantId;
    });
    refresh(applicantId);
    return { ok: true, data: { id: eventId } };
  });
}

/** Locks the event's person (live, not archived) and then the event, in that order, so two changes never race. */
async function lockEvent(tx: Tx, eventId: string) {
  const [peek] = await tx.select({ applicantId: poolEvents.applicantId }).from(poolEvents).where(eq(poolEvents.id, eventId));
  if (!peek) throw new ActionFailure(EVENT_NOT_FOUND);
  await lockLiveApplicant(tx, peek.applicantId);
  const [e] = await tx.select().from(poolEvents).where(eq(poolEvents.id, eventId)).for("update");
  if (!e) throw new ActionFailure(EVENT_NOT_FOUND);
  return e;
}

/** Records what happened (confirmed, no show, passed, a system check result...), with an optional remark kept in the history. */
export async function setEventOutcome(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.interview");
    const parsed = outcomeSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const v = parsed.data;
    const applicantId = await db.transaction(async (tx) => {
      const e = await lockEvent(tx, v.eventId);
      const kind = e.kind as PoolEventKind;
      if (!outcomesFor(kind).includes(v.outcome)) throw new ActionFailure(`That outcome is not for ${kind === "system_check" ? "a system check" : `an ${POOL_EVENT_KIND_LABELS[kind].toLowerCase()}`}.`);
      if (e.outcome === v.outcome) throw new ActionFailure("It already has that outcome.");
      // A finished one stays finished (a wrong result can be corrected to another final one); HR schedules a new one instead.
      if (!isOpenOutcome(e.outcome as PoolOutcome) && isOpenOutcome(v.outcome)) throw new ActionFailure(FINISHED);
      const remark = v.remark ?? null;
      await tx.update(poolEvents).set({ outcome: v.outcome, remarks: remark, updatedAt: new Date() }).where(eq(poolEvents.id, e.id));
      await tx.insert(poolEventHistory).values({ eventId: e.id, applicantId: e.applicantId, fromOutcome: e.outcome, toOutcome: v.outcome, remark, byUserId: actor.id });
      await writeAudit({ actor, action: "pool.event_outcome", targetType: "pool_event", targetId: e.id, before: { outcome: e.outcome }, after: { outcome: v.outcome, remark: filled(remark) } }, tx);
      return e.applicantId;
    });
    refresh(applicantId);
    return { ok: true, data: undefined };
  });
}

/** A follow-up HR sent: about what, how, and (optionally) on which earlier day. */
export async function logFollowUp(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.interview");
    const parsed = followUpSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const v = parsed.data;
    if (v.on) {
      const problem = followUpDayProblem(v.on);
      if (problem) return fail(problem);
    }
    // A picked day is stored at midday UTC so it reads the same in Arizona and Manila.
    const at = v.on ? new Date(`${v.on}T12:00:00Z`) : new Date();
    await db.transaction(async (tx) => {
      const a = await lockLiveApplicant(tx, v.applicantId);
      await tx.insert(poolFollowUps).values({ applicantId: a.id, about: v.about, channel: v.channel, at, note: v.note ?? null, byUserId: actor.id });
      await writeAudit({ actor, action: "pool.follow_up", targetType: "pool_applicant", targetId: a.id, after: { about: v.about, channel: v.channel, at: at.toISOString(), note: filled(v.note) } }, tx);
    });
    refresh(v.applicantId);
    return { ok: true, data: undefined };
  });
}
