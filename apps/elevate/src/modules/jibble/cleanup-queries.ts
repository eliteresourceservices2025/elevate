import "server-only";
import { sql } from "drizzle-orm";
import { authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { MAX_OPEN_SESSION_MS } from "@/modules/attendance/clock";
import { reportName } from "@/modules/org/service";

// What is still wrong for people Jibble was turned off for: a session left open, Jibble time that arrived after the switch, and flags
// or open Jibble issues that no longer apply. Counts and names only. Fixing is in cleanup-actions.ts.

export type CleanupPerson = {
  employeeId: string;
  name: string;
  team: string | null;
  /** A session open longer than the longest allowed day (since when). */
  stuckSince: string | null;
  /** Jibble-sourced clock events dated after Jibble was turned off for them. */
  jibbleEventsAfter: number;
  /** Days still carrying a Jibble flag, plus open Jibble issues. */
  staleFlags: number;
};

export type JibbleCleanup = { people: CleanupPerson[]; totals: { stuck: number; jibbleEvents: number; staleFlags: number } };

export async function getJibbleCleanup(): Promise<JibbleCleanup> {
  const user = await requireUser();
  await authorize(user, "jibble.manage");
  const rows = (await db.execute(sql`
    with off as (
      select e.id, e.legal_first_name as first, e.legal_last_name as last, e.preferred_name as preferred, t.name as team,
        (select r.set_at from time.jibble_retirement r where r.employee_id = e.id and r.retired order by r.set_at desc, r.id desc limit 1) as off_at
      from core.employees e left join core.teams t on t.id = e.team_id
      where e.archived_at is null and e.status <> 'separated'
        and coalesce((select r.retired from time.jibble_retirement r where r.employee_id = e.id order by r.set_at desc, r.id desc limit 1), false)
    )
    select o.id, o.first, o.last, o.preferred, o.team,
      (select max(c.occurred_at) from time.v_clock_events c where c.employee_id = o.id and c.type = 'clock_in'
         and coalesce((select c2.type from time.v_clock_events c2 where c2.employee_id = o.id order by c2.occurred_at desc, c2.created_at desc limit 1), 'clock_out') <> 'clock_out'
         and c.occurred_at < now() - (${MAX_OPEN_SESSION_MS} || ' milliseconds')::interval) as stuck_since,
      (select count(*)::int from time.v_clock_events c where c.employee_id = o.id and c.source = 'jibble' and c.occurred_at > o.off_at) as jibble_events,
      ((select count(*)::int from time.attendance_days d where d.employee_id = o.id and d.date >= current_date - 60 and d.flags && array['jibble_mismatch','no_screenshots']::text[])
        + (select count(*)::int from time.jibble_mismatches m where m.employee_id = o.id and m.resolved_at is null)) as stale_flags
    from off o order by o.last, o.first limit 1000`)) as unknown as { id: string; first: string; last: string; preferred: string | null; team: string | null; stuck_since: Date | null; jibble_events: number; stale_flags: number }[];
  const people = rows
    .filter((r) => r.stuck_since || r.jibble_events > 0 || r.stale_flags > 0)
    .map((r) => ({
      employeeId: r.id,
      name: reportName({ first: r.first, last: r.last, preferred: r.preferred }),
      team: r.team,
      stuckSince: r.stuck_since ? new Date(r.stuck_since).toISOString() : null,
      jibbleEventsAfter: r.jibble_events,
      staleFlags: r.stale_flags,
    }));
  return {
    people,
    totals: { stuck: people.filter((p) => p.stuckSince).length, jibbleEvents: people.reduce((n, p) => n + p.jibbleEventsAfter, 0), staleFlags: people.reduce((n, p) => n + p.staleFlags, 0) },
  };
}
