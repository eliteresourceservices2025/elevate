import "server-only";
import { sql } from "drizzle-orm";
import type { db } from "@/lib/db";

/** The first day the grace and billable timesheet rules apply (set once by the migration), or null when they are not on. */
export async function timeRulesFrom(executor: Pick<typeof db, "execute">): Promise<string | null> {
  const [row] = (await executor.execute(sql`select time_rules_from::text as day from time.hours_settings where id = 1`)) as unknown as { day: string | null }[];
  return row?.day ?? null;
}
