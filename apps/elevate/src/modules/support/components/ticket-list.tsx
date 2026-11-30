import { LifeBuoy } from "lucide-react";
import Link from "next/link";
import { DualZoneTime } from "@/components/dual-zone-time";
import { EmptyState } from "@/components/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CATEGORY_INFO } from "../rules";
import type { TicketRow } from "../ticket-queries";
import { TicketStatus } from "./ticket-status";

/** The signed-in person's own tickets. */
export function MyTicketList({ rows }: { rows: TicketRow[] }) {
  if (rows.length === 0) return <EmptyState icon={LifeBuoy} title="No tickets yet" description="When something is not working, send a ticket and follow the answer here." />;
  return (
    <Table stack>
      <TableHeader>
        <TableRow>
          <TableHead>Subject</TableHead>
          <TableHead>Ticket</TableHead>
          <TableHead>Category</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Submitted</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((t) => (
          <TableRow key={t.id}>
            <TableCell>
              <Link href={`/support/${t.id}`} className="font-medium text-primary underline-offset-4 hover:underline">
                {t.subject}
              </Link>
            </TableCell>
            <TableCell label="Ticket">
              <span className="font-mono text-xs">{t.ref}</span>
            </TableCell>
            <TableCell label="Category">{CATEGORY_INFO[t.category].label}</TableCell>
            <TableCell label="Status">
              <TicketStatus status={t.status} forRequester />
            </TableCell>
            <TableCell label="Submitted" className="text-xs text-muted-foreground">
              <DualZoneTime at={t.createdAt} variant="compact" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
