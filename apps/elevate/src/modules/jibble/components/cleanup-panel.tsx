"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { CheckCircle2 } from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { toast } from "@/components/feedback-dialog";
import { TextField } from "@/components/form-fields";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateOnly } from "@/lib/time";
import { clearJibbleLeftovers, voidJibbleTimeAfterSwitch } from "../cleanup-actions";
import type { JibbleCleanup } from "../cleanup-queries";

/** HR: what Jibble left wrong for people it was turned off for. Nothing is deleted: Jibble time is voided with a reason, flags clear on rebuild. */
export function CleanupPanel({ cleanup, canEditHours }: { cleanup: JibbleCleanup; canEditHours: boolean }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const [reason, setReason] = useState("Jibble time after Jibble was turned off");
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, success: string) =>
    start(async () => {
      try {
        const r = await fn();
        if (!r.ok) return void toast.error(r.error ?? "Something went wrong.");
        toast.success(success);
        router.refresh();
      } catch {
        toast.error("No connection. Try again.");
      }
    });

  const withEvents = cleanup.people.filter((p) => p.jibbleEventsAfter > 0);
  const voidFor = async (ids: string[], who: string) => {
    if (!(await confirm({ title: `Remove the Jibble time for ${who}?`, description: "It is taken out of their hours with the reason below, and their days are rebuilt. The records stay, marked as removed. This can be reversed only by adding the time back as a correction.", confirmLabel: "Remove Jibble time", cancelLabel: "Cancel" }))) return;
    run(() => voidJibbleTimeAfterSwitch({ employeeIds: ids, reason }), "The Jibble time was removed and their days rebuilt.");
  };

  if (cleanup.people.length === 0) {
    return <EmptyState icon={CheckCircle2} title="Nothing to clean up" description="No one Jibble was turned off for has an open session, Jibble time from after the switch, or a Jibble flag." />;
  }
  return (
    <section aria-label="Cleanup" className="space-y-4">
      <Alert variant="info">
        These are people Jibble was turned off for who still have something wrong. Open sessions need a real stop time, so fix them in Hours review. Jibble time that arrived after the switch can be removed from their hours here. Jibble flags and open Jibble issues clear when you press Clear Jibble flags.
      </Alert>
      <div className="flex flex-wrap items-end gap-3">
        {canEditHours && withEvents.length > 0 ? (
          <>
            <div className="min-w-64 flex-1">
              <TextField id="cleanup-reason" label="Reason for removing Jibble time" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
            </div>
            <Button type="button" disabled={pending || reason.trim().length < 5} onClick={() => void voidFor(withEvents.map((p) => p.employeeId).slice(0, 200), `${withEvents.length} ${withEvents.length === 1 ? "person" : "people"}`)}>
              Remove Jibble time for everyone listed
            </Button>
          </>
        ) : null}
        {cleanup.totals.staleFlags > 0 ? (
          <Button type="button" variant="outline" disabled={pending} onClick={() => run(() => clearJibbleLeftovers({}), "Jibble flags and open Jibble issues were cleared.")}>
            Clear Jibble flags for everyone
          </Button>
        ) : null}
      </div>
      <div className="scroll-shadow-x overflow-x-auto rounded-xl border bg-card shadow-sm">
        <Table stack>
          <TableHeader>
            <TableRow>
              <TableHead>Person</TableHead>
              <TableHead>Open session</TableHead>
              <TableHead>Jibble time after the switch</TableHead>
              <TableHead>Jibble flags</TableHead>
              <TableHead>Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {cleanup.people.map((p) => (
              <TableRow key={p.employeeId}>
                <TableCell className="font-medium">
                  {p.name}
                  <span className="block text-xs font-normal text-muted-foreground">{p.team ?? "No team"}</span>
                </TableCell>
                <TableCell label="Open session">{p.stuckSince ? `Open since ${formatDateOnly(p.stuckSince.slice(0, 10))}` : "None"}</TableCell>
                <TableCell label="Jibble time after the switch">{p.jibbleEventsAfter > 0 ? `${p.jibbleEventsAfter} ${p.jibbleEventsAfter === 1 ? "entry" : "entries"}` : "None"}</TableCell>
                <TableCell label="Jibble flags">{p.staleFlags > 0 ? `${p.staleFlags}` : "None"}</TableCell>
                <TableCell label="Action">
                  <div className="flex flex-wrap gap-2">
                    {p.stuckSince ? (
                      <Button size="sm" variant="outline" nativeButton={false} render={<Link href="/hours-review" />}>
                        Fix in Hours review
                      </Button>
                    ) : null}
                    {canEditHours && p.jibbleEventsAfter > 0 ? (
                      <Button size="sm" variant="outline" disabled={pending || reason.trim().length < 5} onClick={() => void voidFor([p.employeeId], p.name)}>
                        Remove Jibble time
                      </Button>
                    ) : null}
                    {p.staleFlags > 0 ? (
                      <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => clearJibbleLeftovers({ employeeIds: [p.employeeId] }), "Cleared.")}>
                        Clear flags
                      </Button>
                    ) : null}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
