import "server-only";
import type { db } from "@/lib/db";
import type { Replay } from "./clock";
import { BREAK_GRACE_MINUTES } from "./billing";
import { timeRulesFrom } from "./time-rules";
import { breakAllowanceLeft, dailyBreakAllowance } from "./day-limits";
import { breakChoices, type BreakChoice } from "./break-pieces";
import { loadEffectiveSchedules } from "./schedule-service";
import { shiftsForWork } from "./schedule";

type Executor = Pick<typeof db, "execute" | "insert" | "select" | "update" | "delete">;

/**
 * The day's break: minutes of the allowance not used yet, and which breaks can be started (server-only: reads the person's schedules). Callers authorize first.
 * The day is the one the current session started in (a night shift keeps one allowance across midnight), or today when not working.
 */
export async function breaksToday(executor: Executor, input: { employeeId: string; zone: string; replay: Replay; defaultBreakMinutes: number; nowMs: number }): Promise<{ leftMinutes: number; choices: BreakChoice[] }> {
  const open = input.replay.sessions[input.replay.sessions.length - 1];
  const refMs = open && open.endAt === null ? open.startAt : input.nowMs;
  const work = shiftsForWork(await loadEffectiveSchedules(executor, input.employeeId), input.zone, refMs);
  const allowanceMinutes = dailyBreakAllowance({ shifts: work.shifts, defaultBreakMinutes: input.defaultBreakMinutes });
  const dayStart = work.startMs;
  const breaks = input.replay.sessions.filter((s) => s.startAt >= dayStart).flatMap((s) => s.breaks);
  const rulesFrom = await timeRulesFrom(executor);
  const graceMinutes = rulesFrom !== null && work.day >= rulesFrom ? BREAK_GRACE_MINUTES : 0;
  const leftMinutes = breakAllowanceLeft({ allowanceMinutes, breaks, nowMs: input.nowMs, graceMinutes });
  return { leftMinutes, choices: breakChoices({ breaks, leftMinutes, nowMs: input.nowMs }) };
}
