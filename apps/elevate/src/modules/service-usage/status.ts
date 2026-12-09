import type { UsagePeriod } from "./catalog";

// Pure arithmetic for the usage page: how full a limit is, whether to warn, and where a month is heading. No database, no clock of its own.

export type UsageLevel = "ok" | "watch" | "over";

export type UsageStatus = {
  percent: number;
  level: UsageLevel;
  /** Where a monthly figure will end if the rest of the month looks like so far. Null for day and level figures, and in the first days of a month. */
  projected: number | null;
  projectedOver: boolean;
};

/** The first day of the month (UTC) as YYYY-MM-DD: the key monthly figures are stored under. */
export function monthKey(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

export function daysInMonthUtc(now: Date): number {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
}

/** Linear projection to month end. Needs two full days of data, because the first hours of a month say nothing. */
export function projectMonth(value: number, now: Date): number | null {
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const elapsedDays = (now.getTime() - start) / 86_400_000;
  if (elapsedDays < 2 || value <= 0) return null;
  return Math.round((value / elapsedDays) * daysInMonthUtc(now));
}

export function usageStatus(input: { value: number; limit: number; warnPercent: number; period: UsagePeriod; now: Date }): UsageStatus {
  const { value, limit, warnPercent, period, now } = input;
  const percent = limit > 0 ? Math.round((value / limit) * 1000) / 10 : 0;
  const projected = period === "month" ? projectMonth(value, now) : null;
  const projectedOver = projected !== null && limit > 0 && projected >= limit;
  const level: UsageLevel = percent >= 100 ? "over" : percent >= warnPercent || projectedOver ? "watch" : "ok";
  return { percent, level, projected, projectedOver };
}

/** "12,345" or "1.2 GB" style short number for the page. */
export function formatAmount(value: number, unit: string): string {
  const rounded = Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 100) / 100;
  return `${rounded.toLocaleString("en-US")} ${unit}`;
}
