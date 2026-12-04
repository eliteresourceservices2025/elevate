import "server-only";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { resolveTimeZone } from "@/lib/time";
import { poolEventHistory, poolEvents, poolFollowUps } from "./schema";
import type { Tx } from "./service";

// Helpers for interviews, system checks and follow-ups (interview-actions.ts, interview-queries.ts, the erase). Not a "use server"
// file, so nothing here is a public endpoint.

/** The signed-in person's own time zone (their clock setting), else the company's. */
export async function viewerZone(userId: string): Promise<string> {
  const [row] = (await db.execute(sql`
    select cp.time_zone from time.clock_prefs cp join core.employees e on e.id = cp.employee_id
    where e.user_id = ${userId} and e.archived_at is null limit 1`)) as unknown as { time_zone: string | null }[];
  return resolveTimeZone(row?.time_zone);
}

/** The roles that may run pool interviews (pool.interview); the interviewer on an event is one of them, with an active account. */
const INTERVIEWER_ROLES = ["super_admin", "hr_admin", "recruiter"] as const;

export type InterviewerChoice = { id: string; name: string };

/** Who can be picked as the interviewer, A to Z by name. */
export async function interviewerChoices(): Promise<InterviewerChoice[]> {
  const rows = (await db.execute(sql`
    select u.id::text as id, coalesce(nullif(trim(coalesce(nullif(trim(e.preferred_name), ''), e.legal_first_name) || ' ' || e.legal_last_name), ''), u.email) as name
    from core.users u left join core.employees e on e.user_id = u.id and e.archived_at is null
    where u.archived_at is null and not u.is_guest
      and exists (select 1 from core.user_roles r where r.user_id = u.id and r.role_slug in (${sql.join(INTERVIEWER_ROLES.map((r) => sql`${r}`), sql`, `)}))
    order by lower(coalesce(nullif(trim(coalesce(nullif(trim(e.preferred_name), ''), e.legal_first_name) || ' ' || e.legal_last_name), ''), u.email))`)) as unknown as InterviewerChoice[];
  return rows;
}

export async function isInterviewer(tx: Tx, userId: string): Promise<boolean> {
  const rows = (await tx.execute(sql`
    select 1 from core.users u where u.id = ${userId} and u.archived_at is null and not u.is_guest
      and exists (select 1 from core.user_roles r where r.user_id = u.id and r.role_slug in (${sql.join(INTERVIEWER_ROLES.map((r) => sql`${r}`), sql`, `)}))`)) as unknown as unknown[];
  return rows.length > 0;
}

/** For the privacy erase, inside its transaction (the person locked): blanks every remark, place and note of theirs. */
export async function eraseInterviewTextInTx(tx: Tx, applicantId: string): Promise<void> {
  await tx.update(poolEvents).set({ remarks: null, location: null }).where(eq(poolEvents.applicantId, applicantId));
  await tx.update(poolEventHistory).set({ remark: null }).where(and(eq(poolEventHistory.applicantId, applicantId), isNotNull(poolEventHistory.remark)));
  await tx.update(poolFollowUps).set({ note: null }).where(and(eq(poolFollowUps.applicantId, applicantId), isNotNull(poolFollowUps.note)));
}
