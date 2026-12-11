import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { DEFAULT_TIMEZONE, formatInZone } from "@/lib/time";
import { getJibbleClient, mirrorSendsEnabled, sendsAllowed } from "./client";
import { JibbleError, type JibbleClient } from "./http-client";
import { alertHr, jibblePaused } from "./jobs";
import { jibbleRetiredSql } from "./retirement";
import { jibbleLinkLog } from "./schema";

// The only thing ELEVATE still does in Jibble for someone Jibble is turned off for: stop a timer that is running. It never starts one.
// One Out per running timer, logged as source 'retire'. Nothing here reads or stores anything but the person's state (in, break, out).

export type StopOutcome = "stopped" | "idle" | "failed" | "unknown";

/** Stops one person's Jibble timer if it is running (in or on a break). */
export async function stopRunningJibble(client: JibbleClient, employeeId: string, jibblePersonId: string, why = "Jibble turned off: stopped a running timer"): Promise<StopOutcome> {
  if (!mirrorSendsEnabled() || !sendsAllowed(jibblePersonId) || (await jibblePaused())) return "idle";
  let state: Awaited<ReturnType<JibbleClient["latestState"]>>;
  try {
    state = await client.latestState(jibblePersonId);
  } catch {
    return "unknown";
  }
  if (state === null) return "unknown";
  if (state === "out") return "idle";
  try {
    const { entryId } = await client.clock(jibblePersonId, "Out");
    await db.insert(jibbleLinkLog).values({ employeeId, eventId: null, source: "retire", action: "Out", status: "sent", attempts: 1, sentAt: new Date(), jibbleEntryId: entryId, lastError: why });
    return "stopped";
  } catch (error) {
    const e = error instanceof JibbleError ? error : new JibbleError(null, "unexpected");
    await db.insert(jibbleLinkLog).values({ employeeId, eventId: null, source: "retire", action: "Out", status: "failed", attempts: 1, lastError: e.message });
    return "failed";
  }
}

/** Best effort, right after someone's Jibble is turned off: never throws, so it cannot undo the change. The scheduled watch is the backstop. */
export async function stopJibbleAfterRetire(employeeId: string, client: JibbleClient | null = getJibbleClient()): Promise<StopOutcome> {
  try {
    if (!client) return "idle";
    const [match] = (await db.execute(sql`select jibble_person_id from time.jibble_people where employee_id = ${employeeId}::uuid`)) as unknown as { jibble_person_id: string }[];
    if (!match) return "idle";
    return await stopRunningJibble(client, employeeId, match.jibble_person_id);
  } catch (error) {
    console.error("jibble stop after retire failed:", error instanceof Error ? error.name : "unknown error");
    return "unknown";
  }
}

export type WatchRun = { checked: number; stopped: number; active: number; failed: number };

/**
 * Part of the 30-minute Jibble job (and the 15-minute backstop). For people Jibble is turned off for:
 *  - a timer ELEVATE last started (its last sent call was a start) is checked and stopped;
 *  - anyone with tracked time in Jibble today (one summary call per 40 people) is checked and stopped if running.
 * HR is told once a day, with a count only, when someone is still using Jibble: only HR can remove them there and have the app uninstalled.
 * It never sends In, StartBreak or EndBreak.
 */
export async function runJibbleRetiredWatch(now = new Date(), client: JibbleClient | null = getJibbleClient()): Promise<WatchRun> {
  const run: WatchRun = { checked: 0, stopped: 0, active: 0, failed: 0 };
  if (!client || !mirrorSendsEnabled() || (await jibblePaused())) return run;

  const people = ((await db.execute(sql`
    select e.id as employee_id, p.jibble_person_id,
      exists (
        select 1 from (select l.action, l.fallback from time.jibble_link_log l where l.employee_id = e.id and l.status = 'sent' order by l.created_at desc limit 1) lastcall
        where lastcall.action in ('In', 'EndBreak') or (lastcall.action = 'StartBreak' and not lastcall.fallback)
      ) as maybe_running
    from core.employees e join time.jibble_people p on p.employee_id = e.id
    where e.archived_at is null and e.status <> 'separated' and ${jibbleRetiredSql(sql`e.id`)}
    order by e.id limit 1000`)) as unknown as { employee_id: string; jibble_person_id: string; maybe_running: boolean }[]).filter((p) => sendsAllowed(p.jibble_person_id));
  if (people.length === 0) return run;

  // Who has tracked time in Jibble today (the company's day). A summary failure still lets the "ELEVATE started it" checks run.
  const today = formatInZone(now.getTime(), DEFAULT_TIMEZONE, "yyyy-MM-dd");
  const trackedToday = new Set<string>();
  try {
    for (const d of await client.dailyTracked(people.map((p) => p.jibble_person_id), today, today)) if (d.date === today && d.trackedMinutes > 0) trackedToday.add(d.personId);
  } catch {
    run.failed += 1;
  }

  for (const p of people) {
    const used = trackedToday.has(p.jibble_person_id);
    if (!used && !p.maybe_running) continue;
    if (used) run.active += 1;
    run.checked += 1;
    const outcome = await stopRunningJibble(client, p.employee_id, p.jibble_person_id);
    if (outcome === "stopped") run.stopped += 1;
    else if (outcome === "failed" || outcome === "unknown") run.failed += 1;
  }

  if (run.active > 0) {
    await alertHr(
      "jibble.retired_active",
      "Jibble is still being used by people it was turned off for",
      `${run.active} ${run.active === 1 ? "person" : "people"} had Jibble running or tracked time in Jibble today. ELEVATE stops a running timer but cannot close the Jibble app. Remove them in Jibble and have them uninstall the app. The Clock sources page lists who.`,
      24,
    );
  }
  return run;
}
