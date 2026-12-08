// A break ended early is finished first (owner decision 2026-12-08): using 5 minutes of a 15 minute break leaves a 15 of 10 minutes,
// not a new one. Each part stores the minutes it was allowed (`plannedMinutes`) and the length it belongs to (`pieceMinutes`), so the
// countdown, the 5 minute grace and the overbreak all measure the pieces together without knowing about them.

import { BREAK_CHOICES, MINUTE, type Break } from "./clock";

export type BreakChoice = {
  /** The length chosen: 15, 30 or 60. */
  minutes: (typeof BREAK_CHOICES)[number];
  /** What choosing it gives now. */
  allowedMinutes: number;
  /** True when this finishes a break of that length that was ended early. */
  resumes: boolean;
};

/** What can be started now. `breaks` are the work day's breaks in order; `leftMinutes` is what the daily allowance still has. */
export function breakChoices(input: { breaks: readonly Break[]; leftMinutes: number; nowMs: number }): BreakChoice[] {
  const unused = new Map<number, number>();
  for (const b of input.breaks) {
    if (b.plannedMinutes === null) continue;
    const ran = Math.round(Math.max(0, (b.endAt ?? input.nowMs) - b.startAt) / MINUTE);
    unused.set(b.pieceMinutes ?? b.plannedMinutes, Math.max(0, b.plannedMinutes - ran));
  }
  return BREAK_CHOICES.flatMap((minutes): BreakChoice[] => {
    const rest = unused.get(minutes) ?? 0;
    const allowedMinutes = rest > 0 ? Math.min(rest, input.leftMinutes) : minutes <= input.leftMinutes ? minutes : 0;
    return allowedMinutes > 0 ? [{ minutes, allowedMinutes, resumes: rest > 0 }] : [];
  });
}
