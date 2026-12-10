// What the running clock reads, from what the server says. The web header and the ELEVATE Tracker App (which imports this file) both use
// it, so they cannot show different numbers. Keep it free of imports: the app is built outside this package.

const MINUTE = 60_000;

/** A break may run this many minutes over its chosen length before it is an overbreak. */
export const BREAK_GRACE_MINUTES = 5;

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / MINUTE));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}

/** A running clock: 0:00:42 or 1:23:45. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** The approved window that covers now (or starts within `leadMs`), the one that ends last. */
export function coveringWindow<W extends { startMs: number; endMs: number }>(windows: readonly W[], nowMs: number, leadMs = 5 * MINUTE): W | null {
  return windows.filter((w) => w.startMs <= nowMs + leadMs && w.endMs > nowMs).sort((a, b) => b.endMs - a.endMs)[0] ?? null;
}

/** How far grace can move a stop past the shift's own end and still be that client's hand-over. */
export const HANDOVER_SLACK_MS = 20 * 60_000;

/** Whether the automatic stop is the one at the end of a client's shift that another client follows. */
export function nearHandover(endsMs: number, stopAtMs: number | null): boolean {
  return stopAtMs !== null && stopAtMs >= endsMs && stopAtMs - endsMs <= HANDOVER_SLACK_MS;
}

/** `heldMs`: what was already counted today, shown while waiting for a later shift. */
export type HeaderShift = { startMs: number; finishMs: number; scheduledMinutes: number; countFromMs: number | null; heldMs?: number };

export type HeaderClockInput = {
  state: "out" | "working" | "break";
  sessionStartMs: number | null;
  breakDoneMs: number;
  breakStartMs: number | null;
  breakPlannedMinutes: number | null;
  breakGrace: boolean;
  shift: HeaderShift | null;
  extraWindows: readonly { startMs: number; endMs: number }[];
};

export type HeaderClock = {
  /** The shift whose rules apply right now: null when out, or while approved extra or make-up hours cover now. */
  shift: HeaderShift | null;
  waitingForStart: boolean;
  /** What counts in this session: nothing before the shift, no more than the scheduled hours until the finish. */
  workedMs: number;
  /** Whole minutes left until the finish: leaving now is recorded as leaving early by this much. */
  minutesEarly: number;
  label: "Working" | "Starts" | "On break" | "Break left" | "Break grace" | "Over break by";
  /** The duration beside the label (for "Starts" the shift's start time is shown instead). */
  timeMs: number;
  over: boolean;
  overRed: boolean;
  /** Break time left (negative once over); null with no break or an open-ended one. */
  remainingMs: number | null;
};

export function headerClock(input: HeaderClockInput, nowMs: number): HeaderClock {
  const working = input.state !== "out";
  const shift = working && !coveringWindow(input.extraWindows, nowMs) ? input.shift : null;
  const waitingForStart = shift !== null && nowMs < shift.startMs;
  const countFromMs = shift?.countFromMs ?? input.sessionStartMs;
  const running = !working || countFromMs === null ? 0 : Math.max(0, nowMs - countFromMs - input.breakDoneMs - (input.breakStartMs ? nowMs - input.breakStartMs : 0));
  // While waiting for a shift the count stands still at what was already counted today.
  const elapsed = working && shift && nowMs < shift.startMs ? (shift.heldMs ?? running) : running;
  const workedMs = shift && nowMs <= shift.finishMs ? Math.min(elapsed, shift.scheduledMinutes * MINUTE) : elapsed;
  const minutesEarly = shift ? Math.max(0, Math.round((shift.finishMs - (nowMs - (nowMs % MINUTE))) / MINUTE)) : 0;

  // On a timed break the clock counts down; past zero it counts how far over the person is. Open breaks count up.
  const onBreak = input.state === "break";
  const breakElapsed = onBreak && input.breakStartMs ? nowMs - input.breakStartMs : 0;
  const remainingMs = !onBreak || input.breakPlannedMinutes === null ? null : input.breakPlannedMinutes * MINUTE - breakElapsed;
  const over = remainingMs !== null && remainingMs < 0;
  const inGrace = over && input.breakGrace && -remainingMs! < (BREAK_GRACE_MINUTES + 1) * MINUTE;

  const label = onBreak ? (remainingMs === null ? "On break" : inGrace ? "Break grace" : over ? "Over break by" : "Break left") : waitingForStart ? "Starts" : "Working";
  const timeMs = onBreak ? (remainingMs === null ? breakElapsed : Math.abs(remainingMs)) : workedMs;
  return { shift, waitingForStart, workedMs, minutesEarly, label, timeMs, over, overRed: over && !inGrace, remainingMs };
}

/** What to ask before a clock-out that would count nothing or be recorded as leaving early; null when it would not. */
export function leaveEarlyText(clock: HeaderClock, time: (ms: number) => string): string | null {
  if (!clock.shift || clock.minutesEarly <= 0) return null;
  return clock.waitingForStart
    ? `Your shift starts at ${time(clock.shift.startMs)}. If you clock out now, nothing from this session is counted.`
    : `Your finish time today is ${time(clock.shift.finishMs)}. Clocking out now records ${formatDuration(clock.minutesEarly * MINUTE)} as leaving early.`;
}
