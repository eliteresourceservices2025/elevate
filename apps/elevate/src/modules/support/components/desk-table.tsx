import { Headset } from "lucide-react";
import Link from "next/link";
import { DualZoneTime } from "@/components/dual-zone-time";
import { EmptyState } from "@/components/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { CATEGORY_INFO, replyDueText } from "../rules";
import type { TicketRow } from "../ticket-queries";
import { TicketPriority, TicketStatus } from "./ticket-status";

/** The handler queue. `now` comes from the page so every row is judged at the same moment. */
export function DeskTable({ rows, now }: { rows: TicketRow[]; now: Date }) {
  if (rows.length === 0) return <EmptyState icon={Headset} title="Nothing here" description="No tickets match this view." />;
  return (
    <Table stack>
      <TableHeader>
        <TableRow>
          <TableHead>Subject</TableHead>
          <TableHead>Ticket</TableHead>
          <TableHead>Requester</TableHead>
          <TableHead>Category</TableHead>
          <TableHead>Priority</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Submitted</TableHead>
          <TableHead>Reply due</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((t) => (
          <TableRow key={t.id}>
            <TableCell>
              <Link href={`/support-desk/${t.id}`} className="font-medium text-primary underline-offset-4 hover:underline">
                {t.subject}
              </Link>
              <span className="block text-xs text-muted-foreground">{t.assigneeName ? `Handled by ${t.assigneeName}` : "Nobody yet"}</span>
            </TableCell>
            <TableCell label="Ticket">
              <span className="font-mono text-xs">{t.ref}</span>
            </TableCell>
            <TableCell label="Requester">{t.requesterName}</TableCell>
            <TableCell label="Category">{CATEGORY_INFO[t.category].label}</TableCell>
            <TableCell label="Priority">
              <TicketPriority priority={t.priority} />
            </TableCell>
            <TableCell label="Status">
              <TicketStatus status={t.status} />
            </TableCell>
            <TableCell label="Submitted" className="text-xs text-muted-foreground">
              <DualZoneTime at={t.createdAt} variant="compact" />
            </TableCell>
            <TableCell label="Reply due" className={cn("text-sm", t.overdue && "font-medium text-destructive")}>
              {replyDueText({ status: t.status, firstRepliedAt: t.firstRepliedAt ? new Date(t.firstRepliedAt) : null, firstReplyDueAt: new Date(t.firstReplyDueAt) }, now)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
