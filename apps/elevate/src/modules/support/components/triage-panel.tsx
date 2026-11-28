"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "@/components/feedback-dialog";
import { SelectField } from "@/components/form-fields";
import { Button } from "@/components/ui/button";
import { formatDateOnly } from "@/lib/time";
import { CATEGORIES, CATEGORY_INFO, PRIORITIES, PRIORITY_LABELS, STATUS_LABELS, type Status } from "../rules";
import { linkCorrection, updateTicket } from "../ticket-actions";
import type { TicketDetail } from "../ticket-queries";

/** The handler's controls beside a ticket. Each choice saves at once. */
export function TriagePanel({ ticket, assignable }: { ticket: TicketDetail; assignable: { userId: string; name: string }[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const closed = ticket.status === "closed";
  const run = (work: () => Promise<{ ok: boolean; error?: string; data?: { stillYours: boolean } | undefined }>) =>
    startTransition(async () => {
      try {
        const result = await work();
        if (!result.ok) return void toast.error(result.error ?? "Something went wrong. Try again.");
        if (result.data?.stillYours === false) {
          toast.success("Moved. Other people answer that category.");
          return router.push("/support-desk");
        }
        router.refresh();
      } catch {
        toast.error("No connection. Try again.");
      }
    });
  const change = (set: Record<string, unknown>) => run(() => updateTicket({ ticketId: ticket.id, ...set }));
  const statuses: Status[] = ticket.status === "new" ? ["new", "open", "waiting_on_requester", "resolved"] : ["open", "waiting_on_requester", "resolved"];
  const off = pending || closed;

  return (
    <aside aria-label="Ticket controls" className="space-y-3 rounded-xl border bg-card p-4">
      <SelectField id="tr-status" label="Status" value={ticket.status} disabled={off} onChange={(e) => change({ status: e.target.value })}>
        {(closed ? (["closed"] as Status[]) : statuses).map((s) => (
          <option key={s} value={s} disabled={s === "new"}>
            {STATUS_LABELS[s]}
          </option>
        ))}
      </SelectField>
      <SelectField id="tr-priority" label="Priority" value={ticket.priority} disabled={off} onChange={(e) => change({ priority: e.target.value })}>
        {PRIORITIES.map((p) => (
          <option key={p} value={p}>
            {PRIORITY_LABELS[p]}
          </option>
        ))}
      </SelectField>
      <SelectField id="tr-category" label="Category" value={ticket.category} disabled={off} onChange={(e) => change({ category: e.target.value })}>
        {CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {CATEGORY_INFO[c].label}
          </option>
        ))}
      </SelectField>
      <SelectField id="tr-handler" label="Handled by" value={ticket.assigneeUserId ?? ""} disabled={off} onChange={(e) => change({ assigneeUserId: e.target.value || null })}>
        <option value="">Nobody yet</option>
        {ticket.assigneeUserId && !assignable.some((a) => a.userId === ticket.assigneeUserId) ? <option value={ticket.assigneeUserId}>{ticket.assigneeName} (no longer has access)</option> : null}
        {assignable.map((a) => (
          <option key={a.userId} value={a.userId}>
            {a.name}
          </option>
        ))}
      </SelectField>
      {ticket.corrections.length > 0 ? (
        <SelectField id="tr-correction" label="Time correction" value={ticket.correctionId ?? ""} disabled={pending} onChange={(e) => run(() => linkCorrection({ ticketId: ticket.id, correctionId: e.target.value || null }))}>
          <option value="">Not linked</option>
          {ticket.corrections.map((c) => (
            <option key={c.id} value={c.id}>
              {formatDateOnly(c.day)} · {c.status}
            </option>
          ))}
        </SelectField>
      ) : null}
      {ticket.category === "hours" ? (
        <p className="text-sm">
          <Link href="/attendance?tab=corrections" className="text-primary underline-offset-4 hover:underline">
            Open time corrections
          </Link>
        </p>
      ) : null}
      {!closed && ticket.status !== "resolved" ? (
        <Button className="w-full" disabled={pending} onClick={() => change({ status: "resolved" })}>
          Mark resolved
        </Button>
      ) : null}
    </aside>
  );
}
