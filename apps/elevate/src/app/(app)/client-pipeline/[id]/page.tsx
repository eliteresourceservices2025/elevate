import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Handshake } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { clientTimeZones } from "@/lib/client-time-zones";
import { orNotFound } from "@/lib/or-not-found";
import { DealCard } from "@/modules/client-pipeline/components/deal-card";
import { EditProspectDialog, NewDealDialog } from "@/modules/client-pipeline/components/pipeline-forms";
import { ArchiveProspectButton, LinkClientDialog } from "@/modules/client-pipeline/components/prospect-actions";
import { getPipelineOptions, getProspect } from "@/modules/client-pipeline/queries";

export const metadata: Metadata = { title: "Client" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm">{children || <span className="text-muted-foreground">-</span>}</dd>
    </div>
  );
}

export default async function ProspectPage({ params }: PageProps<"/client-pipeline/[id]">) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const data = await orNotFound(getProspect(id)); // authorize("clientpipeline.view") inside
  if (!data) notFound();
  const options = await getPipelineOptions();
  const { prospect: p, deals, today } = data;
  const timeZones = clientTimeZones(Intl.supportedValuesOf("timeZone"), p.timeZone ? [p.timeZone] : []);

  return (
    <PageContainer width="wide">
      <PageHeader
        title={p.businessName}
        description={[p.industry, p.timeZone, p.vasNeeded ? `${p.vasNeeded} ${p.vasNeeded === "1" ? "VA" : "VAs"} needed` : null].filter(Boolean).join(" · ")}
        breadcrumbs={[{ label: "Client pipeline", href: "/client-pipeline" }, { label: p.businessName }]}
        actions={
          <>
            <ArchiveProspectButton prospectId={p.id} businessName={p.businessName} />
            <EditProspectDialog
              prospectId={p.id}
              initial={{ businessName: p.businessName, contactName: p.contactName ?? "", address: p.address ?? "", phone: p.phone ?? "", email: p.email ?? "", website: p.website ?? "", industry: p.industry ?? "", timeZone: p.timeZone ?? "", vasNeeded: p.vasNeeded ?? "", notes: p.notes ?? "" }}
              timeZones={timeZones}
              industries={[]}
            />
            <NewDealDialog prospectId={p.id} />
          </>
        }
      />

      <section aria-label="Contact details" className="rounded-xl border bg-card p-4">
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Detail label="Contact person">{p.contactName}</Detail>
          <Detail label="Contact number">{p.phone ? <a href={`tel:${p.phone.replace(/[^\d+]/g, "")}`} className="text-primary underline-offset-4 hover:underline">{p.phone}</a> : null}</Detail>
          <Detail label="Email address">{p.email ? <a href={`mailto:${p.email}`} className="text-primary underline-offset-4 hover:underline">{p.email}</a> : null}</Detail>
          <Detail label="Website">
            {p.website ? (
              <a href={p.website} target="_blank" rel="noopener noreferrer nofollow" className="text-primary underline-offset-4 hover:underline">
                {p.website.replace(/^https?:\/\//, "")}
              </a>
            ) : null}
          </Detail>
          <Detail label="Address">{p.address}</Detail>
          <Detail label="How many VAs needed">
            {p.vasNeeded ?? <span className="text-muted-foreground">Not given</span>}
            <span className="block text-xs text-muted-foreground">{p.vasOnOpenDeals} on open deals</span>
          </Detail>
          <Detail label="Client in People">
            <span className="flex flex-wrap items-center gap-2">
              {p.client ? p.client.name : <span className="text-muted-foreground">Not linked yet</span>}
              <LinkClientDialog prospectId={p.id} current={p.client?.id ?? null} clients={options.clients} />
            </span>
          </Detail>
        </dl>
        {p.notes ? (
          <div className="mt-4 border-t pt-3">
            <p className="text-xs text-muted-foreground">Notes</p>
            <p className="whitespace-pre-wrap text-sm">{p.notes}</p>
          </div>
        ) : null}
      </section>

      {deals.length === 0 ? (
        <EmptyState icon={Handshake} title="No deals yet" description="Add the client's first request: the role, how many VAs, and where it stands." />
      ) : (
        deals.map((d) => <DealCard key={d.dealId} deal={d} prospectId={p.id} hasClient={p.client !== null} hasTimeZone={p.timeZone !== null} options={options} today={today} />)
      )}
    </PageContainer>
  );
}
