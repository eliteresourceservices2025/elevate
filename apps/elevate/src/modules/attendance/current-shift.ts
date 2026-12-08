import "server-only";
import { db } from "@/lib/db";
import { historicalHolidayDatesFor } from "@/modules/timeoff/service";
import { shiftNow, type ShiftNow } from "./billing";
import type { Replay } from "./clock";
import { clockSourceOf } from "./clock-source";
import { approvedWindows } from "./extra-hours-service";
import type { HeaderClockInput } from "./header-clock";
import { shiftsForWork } from "./schedule";
import { loadEffectiveSchedules } from "./schedule-service";
import { timeRulesFrom } from "./time-rules";

const DAY_MS = 86_400_000;

/** The shift end for the day being worked, and (once the grace rules are on) what the clock shows about it. */
export async function currentShift(employeeId: string, zone: string, replay: Replay, sessionStartMs: number | null): Promise<{ endMs: number | null; shift: ShiftNow | null; breakGrace: boolean }> {
  const now = Date.now();
  const work = shiftsForWork(await loadEffectiveSchedules(db, employeeId), zone, sessionStartMs ?? now);
  const endMs = work.shifts.length > 0 ? work.shifts[work.shifts.length - 1].endMs : null;
  const rulesFrom = await timeRulesFrom(db);
  const breakGrace = rulesFrom !== null && work.day >= rulesFrom;
  if (!breakGrace || (await historicalHolidayDatesFor(db, employeeId, work.day, work.day)).has(work.day)) return { endMs, shift: null, breakGrace };
  const sessions = replay.sessions.filter((s) => (s.endAt ?? now) > work.startMs);
  return { endMs, shift: shiftNow({ sessions, shifts: work.shifts, nowMs: now }), breakGrace };
}

/** Everything the running clock is worked out from, for the web header and the Tracker App alike. */
export async function loadRunningClock(employeeId: string, zone: string, replay: Replay): Promise<HeaderClockInput & { shift: ShiftNow | null; extraWindows: { startMs: number; endMs: number }[]; shiftEndMs: number | null; clockSource: "elevate" | "jibble" }> {
  const open = replay.sessions[replay.sessions.length - 1];
  const live = replay.state !== "out" && open && open.endAt === null ? open : null;
  const openBreak = live?.breaks.find((b) => b.endAt === null) ?? null;
  const clockSource = await clockSourceOf(db, employeeId);
  const around = await currentShift(employeeId, zone, replay, live?.startAt ?? null);
  return {
    state: replay.state,
    sessionStartMs: live?.startAt ?? null,
    breakDoneMs: live ? live.breaks.filter((b) => b.endAt !== null).reduce((sum, b) => sum + (b.endAt! - b.startAt), 0) : 0,
    breakStartMs: openBreak?.startAt ?? null,
    breakPlannedMinutes: openBreak?.plannedMinutes ?? null,
    breakGrace: around.breakGrace,
    shift: clockSource === "elevate" ? around.shift : null,
    shiftEndMs: clockSource === "elevate" && around.shift ? around.shift.finishMs : around.endMs,
    extraWindows: (await approvedWindows(db, employeeId, Date.now() - 12 * 3_600_000, Date.now() + DAY_MS)).map((w) => ({ startMs: w.startMs, endMs: w.endMs })),
    clockSource,
  };
}
