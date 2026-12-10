import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { ActionFailure } from "@/lib/run-action";
import { hrUserIds, notify } from "@/modules/notifications/service";
import { reportName, timeChainUserIds } from "@/modules/org/service";
import { formatInZone } from "@/lib/time";
import { handoverAfter } from "./billing";
import { replayClock, type Replay } from "./clock";
import { HANDOVER_SLACK_MS } from "./header-clock";
import { shiftsForWork } from "./schedule";
import { loadEffectiveSchedules } from "./schedule-service";
import { clockSourceOf } from "./clock-source";
import { computeStopLimit, currentClientOf } from "./auto-stop-limit";
import { loadRecentEvents, performClock, prefsFor } from "./service";

// The clock stopping by itself when a person's hours are used up (design 2026-11-24). It appends a clock-out (and the end of a break)
// with source 'auto_stop', stamped at the moment the limit was reached, never earlier than the person's last event. Safe to run twice.

export type AutoStopResult = { status: "stopped" } | { status: "stale" } | { status: "excluded" } | { status: "early"; limitMs: number };

type Row = { user_id: string | null; email: string | null; first: string; last: string; preferred: string | null };

/** The names of the client being worked and the one whose shift follows, with when to clock in for it; null when none follows. */
async function nextClientAfter(employeeId: string, replay: Replay, stoppedMs: number, nowMs: number): Promise<{ current: string; name: string; when: string } | null> {
  const open = replay.sessions[replay.sessions.length - 1];
  const zone = (await prefsFor(db, employeeId)).zone;
  const work = shiftsForWork(await loadEffectiveSchedules(db, employeeId), zone, open?.startAt ?? nowMs);
  // A finish moved by grace is a little past the shift's own end, so look 20 minutes before the stop for the shift that ended.
  const handover = handoverAfter(work.shifts, currentClientOf(replay), stoppedMs - HANDOVER_SLACK_MS);
  if (!handover) return null;
  const rows = (await db.execute(sql`select id, name from core.clients where id in (${handover.clientId}, ${handover.nextClientId})`)) as unknown as { id: string; name: string }[];
  const named = (id: string) => rows.find((r) => r.id === id)?.name;
  const current = named(handover.clientId);
  const name = named(handover.nextClientId);
  if (!current || !name) return null;
  return { current, name, when: handover.nextStartsMs > nowMs ? `at ${formatInZone(handover.nextStartsMs, zone, "h:mm a")}` : "now" };
}

/** Stops one person's clock if their limit has passed. Returns "early" with the moment to try again when there is still time left. */
export async function runAutoStop(employeeId: string, nowMs = Date.now()): Promise<AutoStopResult> {
  if ((await clockSourceOf(db, employeeId)) === "jibble") return { status: "excluded" };
  const events = await loadRecentEvents(db, employeeId);
  const replay = replayClock(events);
  if (replay.state === "out") return { status: "stale" };

  const limit = await computeStopLimit(db, employeeId, nowMs, { replay });
  if (!limit) return { status: "excluded" };
  if (limit.limitMs > nowMs) return { status: "early", limitMs: limit.limitMs };
  // Read before the stop: which client was being worked, and which one follows today. The sweep may come late, so ask about the moment of the stop.
  const stoppedMs = Number.isFinite(limit.overrunMs) ? limit.limitMs - limit.overrunMs : limit.limitMs;
  const next = limit.reason === "shift_end" || limit.reason === "client_allotment" ? await nextClientAfter(employeeId, replay, stoppedMs, nowMs).catch(() => null) : null; // wording only: never holds up the stop

  const [who] = (await db.execute(sql`
    select e.user_id, u.email, e.legal_first_name as first, e.legal_last_name as last, e.preferred_name as preferred
    from core.employees e left join core.users u on u.id = e.user_id where e.id = ${employeeId}`)) as unknown as Row[];
  if (!who?.user_id || !who.email) return { status: "stale" }; // no sign-in account, so no clock to stop
  const userId = who.user_id;

  // The stop is stamped inside the person's lock (the moment the limit was reached, never before their last event; the two events of a stop on a
  // break are one millisecond apart so they replay in order).
  try {
    await performClock({ id: userId, email: who.email }, "clock_out", {}, { nowMs });
  } catch (error) {
    if (!(error instanceof ActionFailure)) throw error;
    // Someone clocked out first, or the hours were not used up after all (the person's events changed since the check above).
    const again = await computeStopLimit(db, employeeId, nowMs, { replay: replayClock(await loadRecentEvents(db, employeeId)) });
    return again && again.limitMs > nowMs ? { status: "early", limitMs: again.limitMs } : { status: "stale" };
  }

  const name = reportName({ first: who.first, last: who.last, preferred: who.preferred });
  await db.transaction(async (tx) => {
    const chain = await timeChainUserIds(tx, employeeId);
    const leads = (chain.length > 0 ? chain.slice(0, 1) : await hrUserIds()).filter((id) => id !== userId);
    const own = next ? `Your ${next.current} hours ended. Clock in for ${next.name} ${next.when} to continue.` : "Your hours for today were used up. If you need to keep working, ask your lead for extra hours first.";
    const theirs = next ? `Their ${next.current} hours ended. ${next.name} is next.` : "Their hours for today were used up.";
    await notify(tx, [
      { userId, kind: "attendance.auto_stopped", title: "Your clock stopped automatically", body: own, link: "/attendance" },
      ...leads.map((lead) => ({ userId: lead, kind: "attendance.auto_stopped", title: `${name} was clocked out automatically`, body: theirs, link: "/team-attendance" })),
    ]);
  });
  return { status: "stopped" };
}

/** Everyone still clocked in is checked against their limit. Run by the job service and by the host's 15-minute backstop. */
export async function runAutoStopSweep(nowMs = Date.now()): Promise<{ checked: number; stopped: number }> {
  const open = (await db.execute(sql`
    select last.employee_id from (
      select distinct on (employee_id) employee_id, type
      from time.v_clock_events where occurred_at > to_timestamp(${(nowMs - 36 * 3_600_000) / 1000})
      order by employee_id, occurred_at desc, created_at desc
    ) last where last.type <> 'clock_out'`)) as unknown as { employee_id: string }[];
  let stopped = 0;
  for (const r of open) {
    const result = await runAutoStop(r.employee_id, nowMs);
    if (result.status === "stopped") stopped += 1;
  }
  return { checked: open.length, stopped };
}
