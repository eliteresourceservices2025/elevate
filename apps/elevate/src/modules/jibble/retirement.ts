import "server-only";
import { sql, type SQL } from "drizzle-orm";
import type { db } from "@/lib/db";
import { writeAudit } from "@/modules/audit/write";
import type { RETIREMENT_REASONS } from "./schema";

/**
 * "Jibble is turned off for this person" (time.jibble_retirement). One rule for every Jibble code path: ELEVATE never clocks a retired
 * person in, out or onto a break in Jibble, never repairs, compares or flags them, and never restarts a timer they stopped. The only call it
 * may still make is one Out to stop a timer that is running (see retired-watch.ts). Jibble is being phased out.
 */

type Reader = Pick<typeof db, "execute">;
type Writer = Pick<typeof db, "execute" | "insert">;

/** SQL for "the newest retirement row of this person says retired" (no row = not retired). */
export const jibbleRetiredSql = (employeeId: SQL): SQL =>
  sql`coalesce((select r.retired from time.jibble_retirement r where r.employee_id = ${employeeId} order by r.set_at desc, r.id desc limit 1), false)`;

export async function isJibbleRetired(executor: Reader, employeeId: string): Promise<boolean> {
  const [row] = (await executor.execute(sql`select ${jibbleRetiredSql(sql`${employeeId}::uuid`)} as retired`)) as unknown as { retired: boolean }[];
  return Boolean(row?.retired);
}

/**
 * Turns Jibble off (or back on, for someone moved to the Jibble clock) for one person. Append-only: a change is a new row, written with its
 * audit entry in the caller's transaction. Returns whether anything changed.
 */
export async function setJibbleRetired(tx: Writer, actor: { id: string; email: string } | null, employeeId: string, retired: boolean, reason: (typeof RETIREMENT_REASONS)[number]): Promise<boolean> {
  if ((await isJibbleRetired(tx, employeeId)) === retired) return false;
  await tx.execute(sql`insert into time.jibble_retirement (employee_id, retired, reason, set_by) values (${employeeId}::uuid, ${retired}, ${reason}, ${actor?.id ?? "00000000-0000-0000-0000-000000000000"}::uuid)`);
  await writeAudit({ actor, action: retired ? "jibble.retire" : "jibble.unretire", targetType: "employee", targetId: employeeId, metadata: { reason } }, tx);
  return true;
}
