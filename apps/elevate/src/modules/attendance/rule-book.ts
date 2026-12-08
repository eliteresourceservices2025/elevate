import "server-only";
import type { db } from "@/lib/db";
import { formatInZone } from "@/lib/time";
import { historicalHolidayDatesFor } from "@/modules/timeoff/service";
import { rulesByDay, type DayRuleBook } from "./billing";
import { clockSourceOf } from "./clock-source";
import { approvedWindows } from "./extra-hours-service";
import { approvedMakeupWindows } from "./makeup-service";
import { loadEffectiveSchedules } from "./schedule-service";
import { timeRulesFrom } from "./time-rules";

const DAY_MS = 86_400_000;

/** One person's grace and billable rules over a stretch of time, for turning clock events into days (the same inputs the rebuild uses). */
export async function loadRuleBook(executor: Pick<typeof db, "execute" | "select">, employeeId: string, zone: string, fromMs: number, toMs: number): Promise<DayRuleBook> {
  const date = (ms: number) => formatInZone(ms, zone, "yyyy-MM-dd");
  return rulesByDay({
    rulesFrom: await timeRulesFrom(executor),
    schedules: await loadEffectiveSchedules(executor as typeof db, employeeId),
    zone,
    windows: [...(await approvedWindows(executor as typeof db, employeeId, fromMs, toMs + DAY_MS)), ...(await approvedMakeupWindows(executor as typeof db, employeeId, fromMs, toMs + DAY_MS))],
    holidays: await historicalHolidayDatesFor(executor as typeof db, employeeId, date(fromMs - DAY_MS), date(toMs + DAY_MS)),
    billable: (await clockSourceOf(executor as typeof db, employeeId)) !== "jibble",
  });
}
