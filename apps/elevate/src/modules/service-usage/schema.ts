import { check, date, index, integer, numeric, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ops } from "@/modules/audit/schema";
import { users } from "@/modules/core/schema";

// Free-plan usage monitoring (Settings > Service usage). Figures about our own outside services: counts and sizes only, never data from them.

/** A Super Admin's edit of a default limit or warning level. A service or metric with no row uses the defaults in catalog.ts. */
export const serviceLimits = ops
  .table(
    "service_limits",
    {
      service: text("service").notNull(),
      metric: text("metric").notNull(),
      limitValue: numeric("limit_value", { precision: 14, scale: 2 }).notNull(),
      /** Warn when usage reaches this share of the limit. */
      warnPercent: integer("warn_percent").notNull().default(80),
      updatedBy: uuid("updated_by").references(() => users.id),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [primaryKey({ columns: [t.service, t.metric] }), check("service_limits_warn_chk", sql`${t.warnPercent} between 10 and 100`), check("service_limits_value_chk", sql`${t.limitValue} > 0`)],
  )
  .enableRLS();

/**
 * One figure per service, metric, month and kind. "manual" is what a Super Admin typed from the vendor's dashboard; "snapshot" is the highest
 * figure we measured ourselves that month (so past months stay readable for the executives).
 */
export const serviceUsageEntries = ops
  .table(
    "service_usage_entries",
    {
      service: text("service").notNull(),
      metric: text("metric").notNull(),
      /** First day of the month (UTC). */
      period: date("period").notNull(),
      kind: text("kind").notNull(),
      value: numeric("value", { precision: 16, scale: 2 }).notNull(),
      enteredBy: uuid("entered_by").references(() => users.id),
      enteredAt: timestamp("entered_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [primaryKey({ columns: [t.service, t.metric, t.period, t.kind] }), check("service_usage_kind_chk", sql`${t.kind} in ('manual','snapshot')`), check("service_usage_value_chk", sql`${t.value} >= 0`)],
  )
  .enableRLS();

/** Our own monthly run counts (job runs), added to as they happen. */
export const serviceUsageCounters = ops
  .table(
    "service_usage_counters",
    {
      service: text("service").notNull(),
      metric: text("metric").notNull(),
      period: date("period").notNull(),
      count: integer("count").notNull().default(0),
    },
    (t) => [primaryKey({ columns: [t.service, t.metric, t.period] }), index("service_usage_counters_period_idx").on(t.period)],
  )
  .enableRLS();
