import { index, integer, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { ops } from "@/modules/audit/schema";

// System health: every scheduled job checks in when it runs, so a job that stops (the job service is down, a limit is hit)
// is noticed instead of failing silently. Only the job name, times and a short error name are stored: no data from the job.

export const jobRuns = ops
  .table("job_runs", {
    job: text("job").primaryKey(),
    /** When ELEVATE first knew of the job: one that has not run long after this was never started. */
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow(),
    lastStartedAt: timestamp("last_started_at", { withTimezone: true }),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    /** The error's class name only, never its message (which could hold request data). */
    lastError: text("last_error"),
    runs: integer("runs").notNull().default(0),
  })
  .enableRLS();

// Last-resort rate-limit counters, used only when Upstash and the backup Redis are both unavailable (see src/lib/rate-limit.ts).
// Fixed windows; rows are deleted after a day. The key is the same text the limiter already uses (never logged or audited).
export const rateLimitCounters = ops
  .table(
    "rate_limit_counters",
    {
      policy: text("policy").notNull(),
      key: text("key").notNull(),
      windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
      count: integer("count").notNull().default(0),
    },
    (t) => [primaryKey({ columns: [t.policy, t.key, t.windowStart] }), index("rate_limit_counters_window_idx").on(t.windowStart)],
  )
  .enableRLS();
