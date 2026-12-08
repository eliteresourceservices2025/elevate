import { MINUTE, allocateMinutes, workLog, type DayTotals, type Session } from "./clock";

/** Today's worked time (breaks already left out of the stretches), in total and for each client and project, for the Tracker App's screen. */
export type TodayTotals = { totalMs: number; byWork: { clientId: string; projectId: string | null; ms: number }[] };

export function summarizeToday(stretches: readonly { from: number; to: number; clientId: string | null; projectId: string | null }[]): TodayTotals {
  let totalMs = 0;
  const lines = new Map<string, { clientId: string; projectId: string | null; ms: number }>();
  for (const s of stretches) {
    const ms = s.to - s.from;
    if (ms <= 0) continue;
    totalMs += ms;
    if (s.clientId === null) continue; // time with no client counts in the total but has no line of its own
    const key = `${s.clientId}:${s.projectId ?? ""}`;
    const line = lines.get(key);
    if (line) line.ms += ms;
    else lines.set(key, { clientId: s.clientId, projectId: s.projectId, ms });
  }
  // Whole milliseconds: event times can carry fractions, and the Tracker App reads whole numbers (a fraction makes it unable to read the answer).
  return { totalMs: Math.round(totalMs), byWork: [...lines.values()].map((l) => ({ ...l, ms: Math.round(l.ms) })) };
}

/**
 * The day as the timesheet reads it (see billing.ts), split by client and project. A client's counted minutes are shared between its
 * projects in the proportion of the time worked on each, leaving out what came before the day started counting.
 */
export function billableToday(day: DayTotals | undefined, sessions: readonly Session[], nowMs: number): TodayTotals {
  if (!day) return { totalMs: 0, byWork: [] };
  const mine = new Set(day.sessionList.map((s) => s.startAt));
  const counted = new Map(day.billing?.sessions.map((s) => [s.startAt, s.billableIn]));
  const stretches = sessions
    .filter((s) => mine.has(s.startAt))
    .flatMap((s) => {
      const from = counted.has(s.startAt) ? counted.get(s.startAt)! : s.startAt;
      if (from === null) return [];
      return workLog(s, nowMs).map((w) => ({ ...w, from: Math.max(w.from, from) }));
    });
  const lines = summarizeToday(stretches).byWork;
  for (const client of day.clients) {
    const own = lines.filter((l) => l.clientId === client.clientId);
    const shares = allocateMinutes(client.workedMinutes, own.map((l) => l.ms));
    own.forEach((l, i) => (l.ms = shares[i] * MINUTE));
  }
  return { totalMs: day.workedMinutes * MINUTE, byWork: lines };
}
