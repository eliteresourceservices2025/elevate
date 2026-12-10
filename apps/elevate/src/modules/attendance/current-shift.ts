import "server-only";
import { db } from "@/lib/db";
import { historicalHolidayDatesFor } from "@/modules/timeoff/service";
import { handoverAfter, shiftNow, wholeDayClock, type Handover, type ShiftNow } from "./billing";
import type { Replay } from "./clock";
import { clockSourceOf } from "./clock-source";
import { approvedWindows } from "./extra-hours-service";
import type { HeaderClockInput } from "./header-clock";
import { shiftsForWork, workDayOf } from "./schedule";
import { loadEffectiveSchedules } from "./schedule-service";
import { timeRulesFrom } from "./time-rules";
import { approvedMakeupWindows } from "./makeup-service";

const DAY_MS = 86_400_000;

/** The day being worked (a night shift stays whole), and which rules judge it. */
async function loadDay(employeeId: string, zone: string, atMs: number) {
  const schedules = await loadEffectiveSchedules(db, employeeId);
  const work = shiftsForWork(schedules, zone, atMs);
  const rulesFrom = await timeRulesFrom(db);
  const breakGrace = rulesFrom !== null && work.day >= rulesFrom;
  const judged = breakGrace && !(await historicalHolidayDatesFor(db, employeeId, work.day, work.day)).has(work.day);
  return { schedules, work, breakGrace, judged, endMs: work.shifts.length > 0 ? work.shifts[work.shifts.length - 1].endMs : null };
}

/** The shift end for the day being worked, and (once the grace rules are on) what the clock shows about it. */
export async function currentShift(employeeId: string, zone: string, replay: Replay, sessionStartMs: number | null): Promise<{ endMs: number | null; shift: ShiftNow | null; breakGrace: boolean }> {
  const now = Date.now();
  const { work, breakGrace, judged, endMs } = await loadDay(employeeId, zone, sessionStartMs ?? now);
  if (!judged) return { endMs, shift: null, breakGrace };
  const sessions = replay.sessions.filter((s) => (s.endAt ?? now) > work.startMs);
  return { endMs, shift: shiftNow({ sessions, shifts: work.shifts, nowMs: now }), breakGrace };
}

/** Everything the running clock is worked out from, for the web header and the Tracker App alike. */
export async function loadRunningClock(
  employeeId: string,
  zone: string,
  replay: Replay,
): Promise<HeaderClockInput & { shift: ShiftNow | null; extraWindows: { startMs: number; endMs: number }[]; shiftEndMs: number | null; startedAtMs: number | null; handover: Handover | null; clockSource: "elevate" | "jibble" }> {
  const now = Date.now();
  const open = replay.sessions[replay.sessions.length - 1];
  const live = replay.state !== "out" && open && open.endAt === null ? open : null;
  const openBreak = live?.breaks.find((b) => b.endAt === null) ?? null;
  const clockSource = await clockSourceOf(db, employeeId);
  const { schedules, work, breakGrace, judged, endMs } = await loadDay(employeeId, zone, live?.startAt ?? now);
  const from = Math.min(work.startMs - DAY_MS, now - 12 * 3_600_000);
  const extra = await approvedWindows(db, employeeId, from, now + DAY_MS);
  // The whole day's count: this day's sessions, and approved make-up hours count like approved extra hours.
  const sessions = replay.sessions.filter((s) => s.endAt === null || workDayOf(schedules, zone, s.startAt) === work.day);
  const windows = live && sessions.length > 1 ? [...extra, ...(await approvedMakeupWindows(db, employeeId, from, now + DAY_MS))] : extra;
  const whole = wholeDayClock({ sessions, shifts: judged ? work.shifts : [], windows, nowMs: now });
  const shift = clockSource === "elevate" ? whole.shift : null;
  const clientId = live ? (live.switches[live.switches.length - 1]?.clientId ?? live.clientId) : null;
  return {
    state: replay.state,
    // Where the count starts, not when the person clocked in: moved back by what was already counted today (see wholeDayClock).
    sessionStartMs: live ? whole.sessionStartMs : null,
    startedAtMs: live?.startAt ?? null,
    handover: handoverAfter(work.shifts, clientId, now),
    breakDoneMs: live ? live.breaks.filter((b) => b.endAt !== null).reduce((sum, b) => sum + (b.endAt! - b.startAt), 0) : 0,
    breakStartMs: openBreak?.startAt ?? null,
    breakPlannedMinutes: openBreak?.plannedMinutes ?? null,
    breakGrace,
    shift,
    shiftEndMs: shift ? shift.finishMs : endMs,
    extraWindows: extra.filter((w) => w.endMs > now - 12 * 3_600_000).map((w) => ({ startMs: w.startMs, endMs: w.endMs })),
    clockSource,
  };
}
