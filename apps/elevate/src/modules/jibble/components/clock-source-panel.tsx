"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ClientPager, usePaged } from "@/components/client-pager";
import { useConfirm } from "@/components/confirm-dialog";
import { toast } from "@/components/feedback-dialog";
import { SelectField, TextField } from "@/components/form-fields";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FormDialog } from "@/components/form-dialog";
import { formatDateOnly, formatInZone } from "@/lib/time";
import { importJibbleHours, removeClientMap, retireJibbleForMany, saveClientMap, setClockSource, setJibbleChecklist } from "../clock-source-actions";
import type { ClockSourceOverview } from "../clock-source-queries";
import { CloseSessionForm } from "./close-session-form";

const KIND_TEXT = { project: "Project", activity: "Activity" } as const;

/** Runs a server action from a button: toast the error or the success, then refresh the page. */
function useAct() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const act = (fn: () => Promise<{ ok: boolean; error?: string }>, success: string, after?: () => void) =>
    start(async () => {
      try {
        const result = await fn();
        if (!result.ok) return void toast.error(result.error ?? "Something went wrong.");
        toast.success(success);
        after?.();
        router.refresh();
      } catch {
        toast.error("No connection. Try again.");
      }
    });
  return { act, pending };
}

/** One plain status per person for the phase-out board and table. */
export function phaseOutStatus(p: ClockSourceOverview["people"][number]): { label: string; variant: "info" | "success" | "warning" | "outline" } {
  if (p.source === "jibble") return { label: "On the Jibble clock", variant: "info" };
  if (!p.jibbleOff) return { label: "Jibble not off yet", variant: "warning" };
  if (p.removedInJibble && p.appRemoved) return { label: "Done", variant: "success" };
  return { label: p.removedInJibble ? "Off: uninstall the app" : "Off: remove in Jibble", variant: "outline" };
}

/** One person's row: where their hours come from, a button to change it, and (for Jibble) a button to import the last days now. */
function PersonRow({ person }: { person: ClockSourceOverview["people"][number] }) {
  const { act, pending } = useAct();
  const [days, setDays] = useState("3");
  const fromJibble = person.source === "jibble";
  const status = phaseOutStatus(person);
  return (
    <TableRow>
      <TableCell className="font-medium">
        {person.name}
        <span className="block text-xs font-normal text-muted-foreground">{person.team ?? "No team"}</span>
      </TableCell>
      <TableCell label="Clock">
        <Badge variant={fromJibble ? "info" : "outline"}>{fromJibble ? "Jibble clock" : "ELEVATE clock"}</Badge>
        {!fromJibble ? (
          <Badge variant={status.variant} className="ml-1">
            {status.label}
          </Badge>
        ) : null}
        {person.open ? (
          <span className="mt-1 block text-xs text-muted-foreground">
            Clocked in{person.open.onBreak ? " (on a break)" : ""} since {formatInZone(person.open.since, person.open.zone, "EEE MMM d, h:mm a")}
          </span>
        ) : null}
      </TableCell>
      <TableCell label="Action">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={fromJibble ? "outline" : "default"}
            disabled={pending}
            onClick={() => act(() => setClockSource({ employeeId: person.employeeId, source: fromJibble ? "elevate" : "jibble" }), fromJibble ? "They use the ELEVATE clock again." : "Their hours now come from Jibble.")}
          >
            {fromJibble ? "Use the ELEVATE clock" : "Use the Jibble clock"}
          </Button>
          {fromJibble && person.open ? (
            <FormDialog label="Close session and switch" title={`Close ${person.name}'s open session`} description="Ends the session Jibble left open, then moves them to the ELEVATE clock." variant="outline" triggerSize="sm">
              <CloseSessionForm employeeId={person.employeeId} name={person.name} open={person.open} />
            </FormDialog>
          ) : null}
          {!fromJibble && person.jibbleOff ? (
            <span className="flex flex-wrap items-center gap-3 text-sm">
              <label className="flex items-center gap-1.5">
                <input type="checkbox" className="size-4 accent-primary" checked={person.removedInJibble} disabled={pending} onChange={(e) => act(() => setJibbleChecklist({ employeeId: person.employeeId, step: "removed", done: e.target.checked }), e.target.checked ? "Marked as removed from Jibble." : "Unmarked.")} />
                Removed in Jibble
              </label>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" className="size-4 accent-primary" checked={person.appRemoved} disabled={pending} onChange={(e) => act(() => setJibbleChecklist({ employeeId: person.employeeId, step: "app", done: e.target.checked }), e.target.checked ? "Marked as uninstalled." : "Unmarked.")} />
                App uninstalled
              </label>
            </span>
          ) : null}
          {fromJibble ? (
            <span className="flex items-center gap-1">
              <label className="sr-only" htmlFor={`imp-${person.employeeId}`}>
                Days to import for {person.name}
              </label>
              <select id={`imp-${person.employeeId}`} value={days} onChange={(e) => setDays(e.target.value)} className="h-(--control-h-sm) rounded-md border bg-background px-2 text-sm">
                {[1, 3, 7, 14].map((d) => (
                  <option key={d} value={d}>
                    Last {d} {d === 1 ? "day" : "days"}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => act(() => importJibbleHours({ employeeId: person.employeeId, days }), "Imported from Jibble. Their days are rebuilt.")}
              >
                Import now
              </Button>
            </span>
          ) : null}
        </div>
      </TableCell>
    </TableRow>
  );
}

/** A Jibble id with no client yet: pick the client and save. */
function UnmappedRow({ item, clients }: { item: ClockSourceOverview["unmapped"][number]; clients: ClockSourceOverview["clients"] }) {
  const { act, pending } = useAct();
  const [clientId, setClientId] = useState("");
  return (
    <li className="flex flex-wrap items-end gap-3 rounded-lg border bg-card p-3">
      <div className="min-w-48 flex-1">
        <p className="text-sm font-medium">
          {KIND_TEXT[item.kind]} <code className="font-mono text-xs">{item.jibbleId}</code>
        </p>
        <p className="text-xs text-muted-foreground">
          Last seen {formatDateOnly(item.lastSeenAt.slice(0, 10))}
          {item.example ? `, for example on ${item.example}'s time` : ""}
        </p>
      </div>
      <SelectField id={`um-${item.kind}-${item.jibbleId}`} label="Client" value={clientId} onChange={(e) => setClientId(e.target.value)}>
        <option value="">Choose a client</option>
        {clients.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </SelectField>
      <Button type="button" size="sm" disabled={pending || !clientId} onClick={() => act(() => saveClientMap({ kind: item.kind, jibbleId: item.jibbleId, clientId }), "Saved. It applies at the next import (within 30 minutes).")}>
        Save
      </Button>
    </li>
  );
}

/**
 * People on the ELEVATE clock whom Jibble is still turned on for: ELEVATE can still clock them into Jibble and puts them back in if they
 * stop it by hand. One button turns Jibble off for all of them (and stops any timer that is running).
 */
function TurnJibbleOffCard({ count }: { count: number }) {
  const confirm = useConfirm();
  const { act, pending } = useAct();
  if (count === 0) return null;
  const turnOff = async () => {
    const proceed = await confirm({
      title: `Turn Jibble off for ${count} ${count === 1 ? "person" : "people"}?`,
      description: "ELEVATE will no longer clock them in or out of Jibble, or put them back in if they stop it. A Jibble timer that is running is stopped. This cannot close the Jibble app on their computer: remove them in Jibble and ask them to uninstall it.",
      confirmLabel: "Turn Jibble off",
      cancelLabel: "Cancel",
    });
    if (!proceed) return;
    act(() => retireJibbleForMany({}), "Jibble is turned off for them. A running timer is being stopped.");
  };
  return (
    <Alert variant="warning">
      <p className="font-medium">
        Jibble is not turned off yet for {count} {count === 1 ? "person" : "people"} on the ELEVATE clock.
      </p>
      <p className="mt-1 text-sm">Where a team has Jibble screenshots on, ELEVATE clocks these people into Jibble and puts them back in when they stop it. Turn Jibble off for them once they use the ELEVATE clock.</p>
      <Button type="button" size="sm" className="mt-3" disabled={pending} onClick={() => void turnOff()}>
        Turn Jibble off for {count} {count === 1 ? "person" : "people"}
      </Button>
    </Alert>
  );
}

/** The phase-out at a glance: how many people are where. */
function PhaseOutBoard({ people, stillOn }: { people: ClockSourceOverview["people"]; stillOn: number }) {
  const onJibble = people.filter((p) => p.source === "jibble").length;
  const off = people.filter((p) => p.source !== "jibble" && p.jibbleOff);
  const done = off.filter((p) => p.removedInJibble && p.appRemoved).length;
  const cells = [
    { label: "On the Jibble clock", value: onJibble, hint: "Still clock in Jibble" },
    { label: "Jibble not off yet", value: stillOn, hint: "On the ELEVATE clock" },
    { label: "Jibble off", value: off.length, hint: "ELEVATE never starts it" },
    { label: "Fully done", value: done, hint: "Removed in Jibble, app gone" },
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {cells.map((c) => (
        <div key={c.label} className="rounded-xl border bg-card p-4 shadow-sm">
          <dt className="text-xs font-medium text-muted-foreground">{c.label}</dt>
          <dd className="mt-1 text-2xl font-semibold tabular-nums">{c.value}</dd>
          <p className="text-xs text-muted-foreground">{c.hint}</p>
        </div>
      ))}
    </dl>
  );
}

/** HR: where each person's hours come from, and Jibble's phase-out. */
/** HR: who clocks in Jibble, and which Jibble projects and activities mean which client. */
export function PhaseOutPanel({ overview }: { overview: ClockSourceOverview }) {
  const [find, setFind] = useState("");
  const shown = overview.people.filter((p) => find.trim() === "" || p.name.toLowerCase().includes(find.trim().toLowerCase()));
  const paged = usePaged(shown, find);
  return (
    <section aria-label="Phase-out of Jibble" className="space-y-4">
      <PhaseOutBoard people={overview.people} stillOn={overview.jibbleStillOn} />

      <TurnJibbleOffCard count={overview.jibbleStillOn} />


      <div className="space-y-2">
        <TextField id="cs-find" label="Find a person" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Start typing a name" />
        {overview.people.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nobody is matched to a Jibble account yet. Match people on the Connection tab first.</p>
        ) : (
          <div className="scroll-shadow-x overflow-x-auto rounded-xl border bg-card shadow-sm">
            <Table stack>
              <TableHeader>
                <TableRow>
                  <TableHead>Person</TableHead>
                  <TableHead>Clock</TableHead>
                  <TableHead>Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paged.rows.map((p) => (
                  <PersonRow key={p.employeeId} person={p} />
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {overview.people.length > 0 ? <ClientPager info={paged.info} onPage={paged.setPage} onSize={paged.setPageSize} label="people" /> : null}
      </div>

    </section>
  );
}

/** HR: which Jibble projects and activities mean which client (for the people still on the Jibble clock). */
export function ClientMapPanel({ overview }: { overview: ClockSourceOverview }) {
  const { act, pending } = useAct();
  const [kind, setKind] = useState<"project" | "activity">("project");
  const [jibbleId, setJibbleId] = useState("");
  const [clientId, setClientId] = useState("");
  return (
    <section aria-label="Hours from Jibble" className="space-y-4">
      <Alert variant="info">
        A person on the <strong>Jibble clock</strong> clocks in and out in Jibble. Every 30 minutes ELEVATE reads their time entries (the time, and the project and activity) and turns them into clock events, so hours review, approval and the payroll export work the same for them. Screenshots stay in Jibble.
      </Alert>
      <div className="space-y-3 rounded-2xl border bg-card p-5 shadow-sm">
        <div>
          <h3 className="text-sm font-semibold">Jibble projects and activities → clients</h3>
          <p className="text-xs text-muted-foreground">
            For people on the Jibble clock who work for more than one client: say which client each Jibble project or activity means. An activity wins over a project. A person with one client needs no mapping. Time with no client is flagged &quot;Choose the client&quot; and blocks approval until mapped.
          </p>
        </div>
        {overview.unmapped.length > 0 ? (
          <div className="space-y-2">
            <p className="text-sm font-medium">Seen on entries, with no client yet</p>
            <ul className="space-y-2">
              {overview.unmapped.map((u) => (
                <UnmappedRow key={`${u.kind}|${u.jibbleId}`} item={u} clients={overview.clients} />
              ))}
            </ul>
          </div>
        ) : null}
        {overview.maps.length > 0 ? (
          <ul className="divide-y rounded-lg border">
            {overview.maps.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span>
                  {KIND_TEXT[m.kind]} <code className="font-mono text-xs">{m.jibbleId}</code> → <span className="font-medium">{m.clientName}</span>
                </span>
                <Button type="button" size="xs" variant="ghost" disabled={pending} onClick={() => act(() => removeClientMap({ id: m.id }), "Mapping removed.")}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No mappings yet.</p>
        )}
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            act(() => saveClientMap({ kind, jibbleId, clientId }), "Saved. It applies at the next import (within 30 minutes).", () => setJibbleId(""));
          }}
        >
          <SelectField id="cm-kind" label="Kind" value={kind} onChange={(e) => setKind(e.target.value as "project" | "activity")}>
            <option value="project">Project</option>
            <option value="activity">Activity</option>
          </SelectField>
          <TextField id="cm-id" label="Jibble id" value={jibbleId} onChange={(e) => setJibbleId(e.target.value)} placeholder="Paste the id from Jibble" required />
          <SelectField id="cm-client" label="Client" value={clientId} onChange={(e) => setClientId(e.target.value)} required>
            <option value="">Choose a client</option>
            {overview.clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </SelectField>
          <Button type="submit" disabled={pending || !jibbleId.trim() || !clientId}>
            Add mapping
          </Button>
        </form>
      </div>
    </section>
  );
}
