import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { FormDialog } from "@/components/form-dialog";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { PagerLinks } from "@/components/pager";
import { orNotFound } from "@/lib/or-not-found";
import { parsePaging } from "@/lib/pagination";
import { MyTicketList } from "@/modules/support/components/ticket-list";
import { NewTicketForm } from "@/modules/support/components/new-ticket-form";
import { CATEGORIES, type Category } from "@/modules/support/rules";
import { listMyTickets, oldRequestDestination } from "@/modules/support/ticket-queries";

export const metadata: Metadata = { title: "Support" };

export default async function SupportPage({ searchParams }: PageProps<"/support">) {
  const params = await searchParams;
  // Notifications sent before the Support desk point at /support?id=...
  if (typeof params.id === "string") {
    const destination = await orNotFound(oldRequestDestination(params.id, params.tab === "mine"));
    if (destination) redirect(destination);
  }
  const from = typeof params.from === "string" && /^\/(?!\/)[A-Za-z0-9/_\-.?=&%#]{0,199}$/.test(params.from) ? params.from : null;
  const category = CATEGORIES.find((c): c is Category => c === params.category) ?? null;
  const mine = await orNotFound(listMyTickets(parsePaging(params)));

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Support"
        description={<p>Something not working, or a problem with your hours? Send a ticket and follow the answer here.</p>}
        actions={
          // A link from another page (it carries ?from= or ?category=) opens the form straight away
          <FormDialog label="New ticket" title="New ticket" defaultOpen={Boolean(from || category)} size="lg">
            <NewTicketForm initialCategory={category} from={from} />
          </FormDialog>
        }
      />
      <section aria-label="Your tickets" className="space-y-3">
        <MyTicketList rows={mine.rows} />
        {mine.rows.length > 0 ? <PagerLinks info={mine.info} basePath="/support" label="tickets" /> : null}
      </section>
    </PageContainer>
  );
}
