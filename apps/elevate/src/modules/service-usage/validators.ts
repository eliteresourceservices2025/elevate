import { z } from "zod";
import { findMetric } from "./catalog";

// The largest number the database columns hold (numeric(14,2) for limits, numeric(16,2) for figures) with a little room.
const MAX_LIMIT = 999_999_999_999;
const MAX_VALUE = 99_999_999_999_999;

const metricRef = z.object({ service: z.string().min(1).max(40), metric: z.string().min(1).max(40) }).refine((v) => findMetric(v.service, v.metric) !== null, "Unknown figure.");

export const saveLimitSchema = metricRef.and(
  z.object({
    limitValue: z.number().positive().max(MAX_LIMIT),
    warnPercent: z.number().int().min(10).max(100),
  }),
);

// A figure for "today" cannot be typed: it is measured, and a typed number would only be ignored.
export const saveManualUsageSchema = metricRef
  .refine((v) => findMetric(v.service, v.metric)?.metric.period !== "day", "Daily figures are measured, not typed.")
  .and(z.object({ value: z.number().min(0).max(MAX_VALUE) }));
