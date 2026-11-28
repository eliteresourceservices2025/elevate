"use client";

import { Lock } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "@/components/feedback-dialog";
import { DualZoneTime } from "@/components/dual-zone-time";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useWarnWhenEdited } from "@/components/unsaved-changes";
import { formatDateOnly } from "@/lib/time";
import { cn } from "@/lib/utils";
import { DETAILS_MAX, type Status } from "../rules";
import { openTicketFile, replyToTicket, resolveOwnTicket } from "../ticket-actions";
import type { TicketDetail } from "../ticket-queries";
import { statusText } from "./ticket-status";

/**
 * A ticket's conversation: what was sent, the replies and the status changes, oldest first, then the reply box. A handler can switch
 * the box to an internal note; the box changes colour and its button says so, because the person never sees a note.
 */
export function TicketThread({ ticket }: { ticket: TicketDetail }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [body, setBody] = useState("");
  const [internal, setInternal] = useState(false);
  const { markSaved } = useWarnWhenEdited({ body });
  const handler = ticket.standing === "handler";
  const closed = ticket.status === "closed";

  const run = (work: () => Promise<{ ok: boolean; error?: string }>, done?: () => void) =>
    startTransition(async () => {
      try {
        const result = await work();
        if (!result.ok) return void toast.error(result.error ?? "Something went wrong. Try again.");
        done?.();
        router.refresh();
      } catch {
        toast.error("No connection. Try again.");
      }
    });

  const open = (fileId: string) =>
    startTransition(async () => {
      const result = await openTicketFile({ fileId });
      if (!result.ok) return void toast.error(result.error);
      window.location.assign(result.data.url);
    });

  const timeline = [
    ...ticket.messages.map((m) => ({ at: m.createdAt, message: m, event: null })),
    ...ticket.events.filter((e) => e.kind === "status").map((e) => ({ at: e.createdAt, message: null, event: e })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  return (
    <div className="space-y-4">
      <article aria-label="What was sent" className="space-y-2 rounded-xl border bg-card p-4">
        <p className="text-xs text-muted-foreground">
          {handler ? ticket.requesterName : "You"} · <DualZoneTime at={ticket.createdAt} />
          {ticket.workDate ? ` · Day affected: ${formatDateOnly(ticket.workDate)}` : ""}
        </p>
        <Markdown source={ticket.details} />
        {ticket.files.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {ticket.files.map((f, i) =>
              f.purged ? (
                <span key={f.id} className="text-xs text-muted-foreground">
                  Screenshot {i + 1} was deleted
                </span>
              ) : (
                <Button key={f.id} type="button" size="sm" variant="outline" disabled={pending} onClick={() => open(f.id)}>
                  View screenshot {i + 1}
                </Button>
              ),
            )}
          </div>
        ) : null}
      </article>

      <ul aria-label="Replies and status changes" className="space-y-2">
        {timeline.map((entry) =>
          entry.message ? (
            <li key={entry.message.id} className={cn("space-y-1 rounded-xl border p-3", entry.message.kind === "internal_note" ? "border-warning bg-warning-surface" : entry.message.mine ? "bg-muted" : "bg-card")}>
              <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                {entry.message.kind === "internal_note" ? (
                  <>
                    <Lock aria-hidden className="size-3.5" /> Internal note, the VA can&apos;t see this ·
                  </>
                ) : null}
                <span className="font-medium">{entry.message.mine ? "You" : entry.message.authorName}</span> · <DualZoneTime at={entry.message.createdAt} />
              </p>
              <p className="text-sm whitespace-pre-wrap">{entry.message.body}</p>
            </li>
          ) : (
            <li key={entry.event!.id} className="px-1 text-xs text-muted-foreground">
              Status: {statusText(entry.event!.to as Status, !handler)}
              {entry.event!.actorName ? ` by ${entry.event!.actorName}` : " automatically"} · <DualZoneTime at={entry.event!.createdAt} />
            </li>
          ),
        )}
      </ul>

      {closed ? (
        <p className="text-sm text-muted-foreground">This ticket is closed. {handler ? "" : "Open a new one if you need more help."}</p>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => replyToTicket({ ticketId: ticket.id, body, internal: handler && internal }),
              () => {
                setBody("");
                markSaved();
              },
            );
          }}
        >
          {handler ? (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-primary" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
              Internal note (the VA can&apos;t see it)
            </label>
          ) : null}
          <Label htmlFor="tk-reply">{internal ? "Internal note" : "Reply"}</Label>
          <Textarea id="tk-reply" value={body} onChange={(e) => setBody(e.target.value)} rows={4} maxLength={DETAILS_MAX} required disabled={pending} className={cn(internal && "border-warning bg-warning-surface")} />
          <p className="text-xs text-muted-foreground">Never include passwords, client names or patient information.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={pending || !body.trim()}>
              {internal ? "Save internal note" : "Send reply"}
            </Button>
            {!handler && ticket.status !== "resolved" ? (
              <Button type="button" variant="outline" disabled={pending} onClick={() => run(() => resolveOwnTicket({ ticketId: ticket.id }))}>
                It&apos;s fixed now
              </Button>
            ) : null}
          </div>
        </form>
      )}
    </div>
  );
}
