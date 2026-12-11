"use server";

import { sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { ForbiddenError, authorize, scopeFor } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { fail, runAction, type ActionResult } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import { rebuildAfterChange } from "@/modules/attendance/edit-service";
import { clockEventVoids } from "@/modules/attendance/schema";
import { lockEmployeeClock } from "@/modules/attendance/service";
import { cleanupFlagsSchema, cleanupVoidSchema } from "./validators";

// HR cleans up what Jibble left behind for people it was turned off for. Nothing is edited or deleted: Jibble time after the switch is
// voided (append-only, with a reason, like any wrong event), and stale flags go away because the days are rebuilt without them.

const BAD = "Check the request and try again.";
const first = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? BAD;
const refresh = () => { for (const p of ["/clock-sources", "/attendance", "/team-attendance", "/hours-review"]) revalidatePath(p); };

/** Takes the Jibble time that arrived after Jibble was turned off out of the person's hours, then rebuilds their days. */
export async function voidJibbleTimeAfterSwitch(input: unknown): Promise<ActionResult<{ voided: number; people: number }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "jibble.manage");
    if (scopeFor(actor, "attendance.edit_hours") !== "all") throw new ForbiddenError("attendance.edit_hours");
    const parsed = cleanupVoidSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { reason } = parsed.data;
    let voided = 0;
    let people = 0;
    const rebuilds: { employeeId: string; earliest: number }[] = [];
    for (const employeeId of new Set(parsed.data.employeeIds)) {
      await db.transaction(async (tx) => {
        await lockEmployeeClock(tx, employeeId);
        const events = (await tx.execute(sql`
          select e.id, e.occurred_at from time.clock_events e
          where e.employee_id = ${employeeId}::uuid and e.source = 'jibble'
            and not exists (select 1 from time.clock_event_voids v where v.event_id = e.id)
            and e.occurred_at > (select r.set_at from time.jibble_retirement r where r.employee_id = ${employeeId}::uuid and r.retired order by r.set_at desc, r.id desc limit 1)
            and coalesce((select r.retired from time.jibble_retirement r where r.employee_id = ${employeeId}::uuid order by r.set_at desc, r.id desc limit 1), false)
            and coalesce((select s.source from time.clock_source s where s.employee_id = ${employeeId}::uuid order by s.set_at desc, s.id desc limit 1), 'elevate') = 'elevate'`)) as unknown as { id: string; occurred_at: Date }[];
        if (events.length === 0) return;
        await tx.insert(clockEventVoids).values(events.map((e) => ({ eventId: e.id, reason, voidedBy: actor.id })));
        await writeAudit({ actor, action: "jibble.cleanup_void", targetType: "employee", targetId: employeeId, metadata: { count: events.length, reason } }, tx);
        voided += events.length;
        people += 1;
        rebuilds.push({ employeeId, earliest: Math.min(...events.map((e) => new Date(e.occurred_at).getTime())) });
      });
    }
    for (const r of rebuilds) await rebuildAfterChange(r.employeeId, r.earliest);
    refresh();
    return { ok: true, data: { voided, people } };
  });
}

/** Closes open Jibble issues for people it is off for and rebuilds their last 60 days so the Jibble flags go away. */
export async function clearJibbleLeftovers(input: unknown): Promise<ActionResult<{ people: number; issues: number }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "jibble.manage");
    const parsed = cleanupFlagsSchema.safeParse(input ?? {});
    if (!parsed.success) return fail(first(parsed.error));
    const only = parsed.data.employeeIds ? sql`and e.id in (${sql.join([...new Set(parsed.data.employeeIds)].map((id) => sql`${id}::uuid`), sql`, `)})` : sql``;
    const off = (await db.execute(sql`
      select e.id from core.employees e
      where e.archived_at is null and e.status <> 'separated' ${only}
        and coalesce((select r.retired from time.jibble_retirement r where r.employee_id = e.id order by r.set_at desc, r.id desc limit 1), false)
        and (exists (select 1 from time.attendance_days d where d.employee_id = e.id and d.date >= current_date - 60 and d.flags && array['jibble_mismatch','no_screenshots']::text[])
          or exists (select 1 from time.jibble_mismatches m where m.employee_id = e.id and m.resolved_at is null))
      order by e.id limit 1000`)) as unknown as { id: string }[];
    let issues = 0;
    for (const { id } of off) {
      await db.transaction(async (tx) => {
        const closed = (await tx.execute(sql`
          update time.jibble_mismatches set resolved_at = now(), resolved_by = ${actor.id}::uuid, resolution = 'Jibble turned off for this person'
          where employee_id = ${id}::uuid and resolved_at is null returning id`)) as unknown as { id: string }[];
        issues += closed.length;
        await writeAudit({ actor, action: "jibble.cleanup_flags", targetType: "employee", targetId: id, metadata: { issues: closed.length } }, tx);
      });
      await rebuildAfterChange(id, Date.now() - 60 * 86_400_000);
    }
    refresh();
    return { ok: true, data: { people: off.length, issues } };
  });
}
