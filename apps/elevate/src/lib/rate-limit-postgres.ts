import "server-only";
import { and, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { hashKey } from "./rate-limit-chain";
import { rateLimitCounters } from "@/modules/health/schema";

/**
 * Last-resort limiter: a fixed-window counter in Postgres, used only when Upstash and the backup Redis cannot answer.
 * One atomic upsert per check. Slightly coarser than the sliding window (a burst can straddle a window edge), which is fine for a backup.
 */
export async function postgresAllow(policy: string, key: string, requests: number, windowSeconds: number): Promise<boolean> {
  const [row] = await db
    .insert(rateLimitCounters)
    .values({
      policy,
      key: hashKey(policy, key),
      windowStart: sql`to_timestamp(floor(extract(epoch from now()) / ${windowSeconds}::int) * ${windowSeconds}::int)`,
      count: 1,
    })
    .onConflictDoUpdate({
      target: [rateLimitCounters.policy, rateLimitCounters.key, rateLimitCounters.windowStart],
      set: { count: sql`${rateLimitCounters.count} + 1` },
    })
    .returning({ count: rateLimitCounters.count });

  // About one check in 200 tidies old windows, so no scheduled job is needed.
  if (Math.random() < 0.005) {
    void db
      .delete(rateLimitCounters)
      .where(and(lt(rateLimitCounters.windowStart, sql`now() - interval '1 day'`)))
      .catch(() => console.error("rate limit counter clean-up failed"));
  }
  return row.count <= requests;
}
