import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { orNotFound } from "@/lib/or-not-found";
import { TicketTaskPanel } from "@/modules/projects/components/ticket-task-panel";
import { taskForTicket, taskTargets } from "@/modules/projects/ticket-link";
import { TicketPriority, TicketStatus } from "@/modules/support/components/ticket-status";
import { TicketThread } from "@/modules/support/components/ticket-thread";
import { TriagePanel } from "@/modules/support/components/triage-panel";
import { CATEGORY_INFO } from "@/modules/support/rules";
import { getTicket, listAssignable } from "@/modules/support/ticket-queries";

export const metadata: Metadata = { title: "Support desk ticket" };

export default async function DeskTicketPage({ params }: PageProps<"/support-desk/[ticketId]">) {
  const { ticketId } = await params;
  const ticket = await orNotFound(getTicket(ticketId));
  // Nobody handles their own ticket: they see it as the person who sent it.
  if (ticket.standing === "requester") redirect(`/support/${ticket.id}`);
  const [assignable, task, targets] = await orNotFound(Promise.all([listAssignable(ticket.id), taskForTicket(ticket.id), taskTargets()]));

  return (
    <PageContainer width="wide">
      <PageHeader
        breadcrumbs={[{ label: "Support desk", href: "/support-desk" }, { label: ticket.ref }]}
        title={ticket.subject}
        description={
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{ticket.ref}</span> {CATEGORY_INFO[ticket.category].label} <TicketStatus status={ticket.status} /> <TicketPriority priority={ticket.priority} />
            <span>From {ticket.requesterName}</span>
          </p>
        }
      />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <TicketThread ticket={ticket} />
        <div className="space-y-4">
          <TriagePanel ticket={ticket} assignable={assignable} />
          <TicketTaskPanel ticketId={ticket.id} ticketRef={ticket.ref} task={task} targets={targets} />
        </div>
      </div>
    </PageContainer>
  );
}
