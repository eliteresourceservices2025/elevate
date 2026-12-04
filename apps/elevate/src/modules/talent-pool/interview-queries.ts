import "server-only";
import { and, asc, desc, eq, gte, inArray, isNull, lt, type SQL } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { authorize, can } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { formatInZone } from "@/lib/time";
import { clients } from "@/modules/people/schema";
import type { FollowUpAbout, FollowUpChannel, PoolEventKind, PoolOutcome } from "./constants";
import { interviewerChoices, viewerZone, type InterviewerChoice } from "./interviews";
import { listClientChoices, staffNames, type ClientChoice } from "./queries";
import { isCalendarDay } from "./time-input";
import { poolApplicants, poolEventHistory, poolEvents, poolFollowUps } from "./schema";

// Reads for interviews, system checks and follow-ups (phase 3). Every query starts with requireUser() and authorize("pool.view");
// Executives read them, only pool.interview changes them.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Far above a real day's load; if it is ever reached the page says so rather than dropping rows silently. */
const DAY_LIMIT = 500;

export type EventHistoryRow = { id: string; fromOutcome: PoolOutcome | null; toOutcome: PoolOutcome; remark: string | null; byName: string | null; at: Date };
export type PoolEventRow = {
  id: string;
  kind: PoolEventKind;
  startsAt: Date;
  minutes: number;
  interviewerUserId: string | null;
  interviewerName: string | null;
  clientId: string | null;
  clientName: string | null;
  location: string | null;
  outcome: PoolOutcome;
  remarks: string | null;
  history: EventHistoryRow[];
};
export type FollowUpRow = { id: string; about: FollowUpAbout; channel: FollowUpChannel; at: Date; note: string | null; byName: string | null };

/** One person's interviews and checks (newest first, each with its outcome history oldest first) and follow-ups (newest first). */
export async function listApplicantInterviews(applicantId: string): Promise<{ events: PoolEventRow[]; followUps: FollowUpRow[]; canInterview: boolean; interviewers: InterviewerChoice[]; clients: ClientChoice[]; viewerZone: string } | null> {
  const user = await requireUser();
  await authorize(user, "pool.view");
  if (!UUID.test(applicantId)) return null;
  const [a] = await db
    .select({ id: poolApplicants.id })
    .from(poolApplicants)
    .where(and(eq(poolApplicants.id, applicantId), isNull(poolApplicants.anonymizedAt)));
  if (!a) return null;

  const events = await db
    .select({ event: poolEvents, clientName: clients.name })
    .from(poolEvents)
    .leftJoin(clients, eq(clients.id, poolEvents.clientId))
    .where(eq(poolEvents.applicantId, applicantId))
    .orderBy(desc(poolEvents.startsAt), desc(poolEvents.id));
  const history = events.length
    ? await db
        .select()
        .from(poolEventHistory)
        .where(
          inArray(
            poolEventHistory.eventId,
            events.map((e) => e.event.id),
          ),
        )
        .orderBy(asc(poolEventHistory.at), asc(poolEventHistory.id))
    : [];
  const followUps = await db.select().from(poolFollowUps).where(eq(poolFollowUps.applicantId, applicantId)).orderBy(desc(poolFollowUps.at), desc(poolFollowUps.id));

  const names = await staffNames([...events.map((e) => e.event.interviewerUserId), ...history.map((h) => h.byUserId), ...followUps.map((f) => f.byUserId)]);
  const nameOf = (id: string | null) => (id ? (names.get(id) ?? null) : null);
  const canInterview = can(user, "pool.interview");

  return {
    events: events.map(({ event: e, clientName }) => ({
      id: e.id,
      kind: e.kind as PoolEventKind,
      startsAt: e.startsAt,
      minutes: e.minutes,
      interviewerUserId: e.interviewerUserId,
      interviewerName: nameOf(e.interviewerUserId),
      clientId: e.clientId,
      clientName,
      location: e.location,
      outcome: e.outcome as PoolOutcome,
      remarks: e.remarks,
      history: history
        .filter((h) => h.eventId === e.id)
        .map((h) => ({ id: h.id, fromOutcome: h.fromOutcome as PoolOutcome | null, toOutcome: h.toOutcome as PoolOutcome, remark: h.remark, byName: nameOf(h.byUserId), at: h.at })),
    })),
    followUps: followUps.map((f) => ({ id: f.id, about: f.about as FollowUpAbout, channel: f.channel as FollowUpChannel, at: f.at, note: f.note, byName: nameOf(f.byUserId) })),
    canInterview,
    interviewers: canInterview ? await interviewerChoices() : [],
    clients: canInterview ? await listClientChoices() : [],
    viewerZone: await viewerZone(user.id),
  };
}

export type ScheduleRow = Omit<PoolEventRow, "history" | "interviewerUserId" | "clientId"> & { applicantId: string; fullName: string; positions: string | null };

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Everything on one day of the viewer's own calendar (their zone), earliest first. Archived and erased people are left out. */
export async function listInterviewDay(opts: { day: string | null; kind: PoolEventKind | null }): Promise<{ day: string; today: string; prevDay: string; nextDay: string; viewerZone: string; events: ScheduleRow[]; capped: boolean; canInterview: boolean }> {
  const user = await requireUser();
  await authorize(user, "pool.view");
  const zone = await viewerZone(user.id);
  const today = formatInZone(new Date(), zone, "yyyy-MM-dd");
  // A hand-typed or stale day that is not a real date falls back to today, never an error.
  const day = opts.day && isCalendarDay(opts.day) ? opts.day : today;
  const from = fromZonedTime(`${day}T00:00:00`, zone);
  const to = fromZonedTime(`${addDays(day, 1)}T00:00:00`, zone);

  const conditions: SQL[] = [gte(poolEvents.startsAt, from), lt(poolEvents.startsAt, to)];
  if (opts.kind) conditions.push(eq(poolEvents.kind, opts.kind));
  const rows = await db
    .select({ event: poolEvents, fullName: poolApplicants.fullName, positions: poolApplicants.positions, clientName: clients.name })
    .from(poolEvents)
    .innerJoin(poolApplicants, and(eq(poolApplicants.id, poolEvents.applicantId), isNull(poolApplicants.archivedAt), isNull(poolApplicants.anonymizedAt)))
    .leftJoin(clients, eq(clients.id, poolEvents.clientId))
    .where(and(...conditions))
    .orderBy(asc(poolEvents.startsAt), asc(poolEvents.id))
    .limit(DAY_LIMIT + 1);
  const capped = rows.length > DAY_LIMIT;
  if (capped) rows.length = DAY_LIMIT;
  const names = await staffNames(rows.map((r) => r.event.interviewerUserId));

  return {
    day,
    today,
    prevDay: addDays(day, -1),
    nextDay: addDays(day, 1),
    viewerZone: zone,
    capped,
    canInterview: can(user, "pool.interview"),
    events: rows.map(({ event: e, fullName, positions, clientName }) => ({
      id: e.id,
      applicantId: e.applicantId,
      fullName,
      positions,
      kind: e.kind as PoolEventKind,
      startsAt: e.startsAt,
      minutes: e.minutes,
      interviewerName: e.interviewerUserId ? (names.get(e.interviewerUserId) ?? null) : null,
      clientName,
      location: e.location,
      outcome: e.outcome as PoolOutcome,
      remarks: e.remarks,
    })),
  };
}
