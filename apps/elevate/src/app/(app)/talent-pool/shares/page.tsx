import type { Metadata } from "next";
import Link from "next/link";
import { Link2 } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { PagerLinks } from "@/components/pager";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { orNotFound } from "@/lib/or-not-found";
import { DEFAULT_PAGE_SIZE, parsePaging } from "@/lib/pagination";
import { formatInZone } from "@/lib/time";
import { ShareStateBadge } from "@/modules/talent-pool/components/status-badge";
import { listShares } from "@/modules/talent-pool/share-queries";

export const metadata: Metadata = { title: "Client links" };

const BASE = "/talent-pool/shares";

export default async function ClientLinksPage({ searchParams }: PageProps<"/talent-pool/shares">) {
  const sp = await searchParams;
  const paging = parsePaging({ page: sp.page, size: sp.size });
  const data = await orNotFound(listShares(paging));
  const day = (d: Date) => formatInZone(d, data.viewerZone, "MMM d, yyyy");

  return (
    <PageContainer width="full">
      <PageHeader
        breadcrumbs={[{ label: "Applicant pool", href: "/talent-pool" }, { label: "Client links" }]}
        title="Client links"
        description="Links that show chosen applicants to a client without an account, and what the client picked. Make one from the applicant pool: tick people, then choose Share with a client."
      />
      {data.rows.length === 0 ? (
        <EmptyState icon={Link2} title="No client links yet" description="In the applicant pool, tick the people to show and choose Share with a client." />
      ) : (
        <>
          <Table stack>
            <TableHeader>
              <TableRow>
                <TableHead>Link</TableHead>
                <TableHead>State</TableHead>
                <TableHead>People</TableHead>
                <TableHead>Client picked</TableHead>
                <TableHead>Views</TableHead>
                <TableHead>Made</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell label="Link" className="min-w-48 whitespace-normal">
                    <Link href={`${BASE}/${r.id}`} className="font-medium text-primary underline-offset-4 hover:underline">
                      {r.title}
                    </Link>
                    {r.clientName ? <span className="block text-xs text-muted-foreground">{r.clientName}</span> : null}
                  </TableCell>
                  <TableCell label="State">
                    <ShareStateBadge state={r.state} />
                    <span className="mt-1 block text-xs text-muted-foreground">{r.state === "active" ? `Until ${day(r.expiresAt)}` : r.state === "expired" ? `Ended ${day(r.expiresAt)}` : ""}</span>
                  </TableCell>
                  <TableCell label="People">{r.people}</TableCell>
                  <TableCell label="Client picked" className="whitespace-normal">
                    {r.interview || r.notFit ? `${r.interview} to interview, ${r.notFit} not a fit` : <span className="text-muted-foreground">No answers yet</span>}
                  </TableCell>
                  <TableCell label="Views">
                    {r.viewCount}
                    {r.lastViewedAt ? <span className="block text-xs text-muted-foreground">Last {day(r.lastViewedAt)}</span> : null}
                  </TableCell>
                  <TableCell label="Made" className="whitespace-normal">
                    {day(r.createdAt)}
                    {r.createdByName ? <span className="block text-xs text-muted-foreground">by {r.createdByName}</span> : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <PagerLinks info={data.info} basePath={BASE} defaultSize={DEFAULT_PAGE_SIZE} label="links" />
        </>
      )}
    </PageContainer>
  );
}
