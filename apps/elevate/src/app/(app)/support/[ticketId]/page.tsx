import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { orNotFound } from "@/lib/or-not-found";
import { TicketStatus } from "@/modules/support/components/ticket-status";
import { TicketThread } from "@/modules/support/components/ticket-thread";
import { CATEGORY_INFO } from "@/modules/support/rules";
import { getTicket } from "@/modules/support/ticket-queries";

export const metadata: Metadata = { title: "Support ticket" };

export default async function TicketPage({ params }: PageProps<"/support/[ticketId]">) {
  const { ticketId } = await params;
  const ticket = await orNotFound(getTicket(ticketId));
  // A handler following the person's address goes to the desk view of the same ticket.
  if (ticket.standing === "handler") redirect(`/support-desk/${ticket.id}`);

  return (
    <PageContainer width="form">
      <PageHeader
        breadcrumbs={[{ label: "Support", href: "/support" }, { label: ticket.ref }]}
        title={ticket.subject}
        description={
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{ticket.ref}</span> {CATEGORY_INFO[ticket.category].label} <TicketStatus status={ticket.status} forRequester />
            {ticket.assigneeName ? <span>Handled by {ticket.assigneeName}</span> : null}
          </p>
        }
      />
      <TicketThread ticket={ticket} />
    </PageContainer>
  );
}
