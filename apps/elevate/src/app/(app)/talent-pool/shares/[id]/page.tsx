import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Users } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { FormDialog } from "@/components/form-dialog";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { orNotFound } from "@/lib/or-not-found";
import { formatInZone } from "@/lib/time";
import { ExtendShareForm, RemoveFromShareButton, ShareLinkControls, ShareSettingsForm } from "@/modules/talent-pool/components/share-forms";
import { DecisionBadge, ShareStateBadge } from "@/modules/talent-pool/components/status-badge";
import { SHARE_PROBLEM_LABELS } from "@/modules/talent-pool/constants";
import { listClientChoices } from "@/modules/talent-pool/queries";
import { getShare } from "@/modules/talent-pool/share-queries";

export const metadata: Metadata = { title: "Client link" };

export default async function ClientLinkPage({ params }: PageProps<"/talent-pool/shares/[id]">) {
  const { id } = await params;
  const s = await orNotFound(getShare(id));
  if (!s) notFound();
  const clients = s.canShare ? await listClientChoices() : [];
  const when = (d: Date) => formatInZone(d, s.viewerZone, "MMM d, yyyy h:mm a");
  const day = (d: Date) => formatInZone(d, s.viewerZone, "MMM d, yyyy");
  const off = s.state === "off";

  return (
    <PageContainer width="wide">
      <PageHeader
        breadcrumbs={[{ label: "Applicant pool", href: "/talent-pool" }, { label: "Client links", href: "/talent-pool/shares" }, { label: s.title }]}
        title={s.title}
        description={[s.clientName, `made ${day(s.createdAt)}${s.createdByName ? ` by ${s.createdByName}` : ""}`].filter(Boolean).join(" · ")}
        actions={
          s.canShare && !off ? (
            <>
              <FormDialog label="Extend" variant="outline" title="Extend the link" description="The link works for this many days from now. An expired link comes back.">
                <ExtendShareForm id={s.id} />
              </FormDialog>
              <FormDialog label="Edit" variant="outline" title="Edit the link" size="lg">
                <ShareSettingsForm id={s.id} clients={clients} initial={{ title: s.title, clientId: s.clientId ?? "", clientLabel: s.clientLabel ?? "", message: s.message ?? "", showContact: s.showContact }} />
              </FormDialog>
            </>
          ) : null
        }
      />

      <section aria-labelledby="link-state" className="space-y-3 rounded-xl border bg-card p-4">
        <h2 id="link-state" className="sr-only">
          The link
        </h2>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <ShareStateBadge state={s.state} />
          <span>{off && s.revokedAt ? `Turned off ${day(s.revokedAt)}` : s.state === "active" ? `Works until ${when(s.expiresAt)}` : `Ended ${when(s.expiresAt)}`}</span>
          <span className="text-muted-foreground">
            · Opened {s.viewCount === 1 ? "once" : `${s.viewCount} times`}
            {s.lastViewedAt ? `, last ${when(s.lastViewedAt)}` : ""}
          </span>
          <span className="text-muted-foreground">· {s.showContact ? "Shows email and phone" : "Hides email and phone"}</span>
        </div>
        {s.message ? <p className="whitespace-pre-line text-sm">{s.message}</p> : null}
        <p className="text-xs text-muted-foreground">The link itself is not kept, for safety. If the client lost it, make a new link and send that.</p>
        {s.canShare ? <ShareLinkControls id={s.id} off={off} /> : null}
      </section>

      <section aria-labelledby="link-people" className="space-y-3">
        <h2 id="link-people" className="font-heading text-lg font-semibold">
          People on the link ({s.items.length})
        </h2>
        {s.items.some((i) => i.problem) ? <Alert variant="warning">The client cannot see the people marked below until that is fixed (for example, record their consent again).</Alert> : null}
        {s.items.length === 0 ? (
          <EmptyState icon={Users} title="No one on this link" description="Add people from the applicant pool: tick them and choose Add to a client link." />
        ) : (
          <Table stack>
            <TableHeader>
              <TableRow>
                <TableHead>Applicant</TableHead>
                <TableHead>Files shown</TableHead>
                <TableHead>Client&apos;s answer</TableHead>
                {s.canShare && !off ? (
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {s.items.map((i) => (
                <TableRow key={i.applicantId}>
                  <TableCell label="Applicant" className="min-w-40 whitespace-normal">
                    <Link href={`/talent-pool/${i.applicantId}`} className="font-medium text-primary underline-offset-4 hover:underline">
                      {i.fullName}
                    </Link>
                    {i.positions ? <span className="block text-xs text-muted-foreground">{i.positions}</span> : null}
                    {i.problem ? <span className="block text-xs font-medium text-warning">Hidden from the client: {SHARE_PROBLEM_LABELS[i.problem].toLowerCase()}</span> : null}
                  </TableCell>
                  <TableCell label="Files shown">{[i.hasResume ? "Resume" : null, i.hasVideo ? "Video" : null].filter(Boolean).join(", ") || <span className="text-muted-foreground">None</span>}</TableCell>
                  <TableCell label="Client's answer" className="max-w-80 whitespace-normal">
                    {i.answer ? (
                      <>
                        <DecisionBadge decision={i.answer.decision} />
                        {i.answer.note ? <span className="mt-1 block text-sm">{i.answer.note}</span> : null}
                        <span className="mt-1 block text-xs text-muted-foreground">
                          {i.answer.responderName ? `${i.answer.responderName}, ` : ""}
                          {when(i.answer.at)}
                          {i.answers > 1 ? ` · ${i.answers} answers` : ""}
                        </span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">No answer yet</span>
                    )}
                  </TableCell>
                  {s.canShare && !off ? (
                    <TableCell label="Actions">
                      <RemoveFromShareButton shareId={s.id} applicantId={i.applicantId} name={i.fullName} />
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      {s.history.length > 1 ? (
        <section aria-labelledby="link-history" className="space-y-3">
          <h2 id="link-history" className="font-heading text-lg font-semibold">
            Every answer
          </h2>
          <ol className="space-y-2 text-sm">
            {s.history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-baseline gap-2">
                <span className="text-muted-foreground">{when(h.at)}</span>
                <span className="font-medium">{h.fullName}</span>
                <DecisionBadge decision={h.decision} />
                {h.note ? <span>{h.note}</span> : null}
                {h.responderName ? <span className="text-muted-foreground">({h.responderName})</span> : null}
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </PageContainer>
  );
}
