import type { Metadata } from "next";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { orNotFound } from "@/lib/or-not-found";
import { formatInZone } from "@/lib/time";
import { PipelineSheetUploader, UndoImportButton } from "@/modules/client-pipeline/components/import-views";
import { getImportPage } from "@/modules/client-pipeline/import/queries";

export const metadata: Metadata = { title: "Import the client spreadsheet" };

const STATUS: Record<string, string> = { preview: "Waiting for review", discarded: "Discarded", applied: "Imported", undone: "Undone" };

export default async function PipelineImportPage() {
  const data = await orNotFound(getImportPage()); // authorize("clientpipeline.import") inside
  return (
    <PageContainer width="wide">
      <PageHeader
        title="Import the client spreadsheet"
        description="Bring the clients and deals from the spreadsheet you use today into the pipeline, once. You review every row first."
        breadcrumbs={[{ label: "Client pipeline", href: "/client-pipeline" }, { label: "Import" }]}
      />
      <PipelineSheetUploader />
      {data.recent.length > 0 ? (
        <section aria-label="Recent uploads" className="space-y-2">
          <h2 className="text-lg font-semibold">Recent uploads</h2>
          <Table stack>
            <TableHeader>
              <TableRow>
                <TableHead>File</TableHead>
                <TableHead>Uploaded</TableHead>
                <TableHead>Rows</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.recent.map((b) => (
                <TableRow key={b.id}>
                  <TableCell label="File">
                    {b.status === "preview" ? (
                      <a href={`/client-pipeline/import/${b.id}`} className="text-primary underline-offset-4 hover:underline">
                        {b.fileName}
                      </a>
                    ) : (
                      b.fileName
                    )}
                  </TableCell>
                  <TableCell label="Uploaded">{formatInZone(b.createdAt, undefined, "MMM d, yyyy h:mm a")}</TableCell>
                  <TableCell label="Rows" className="tabular-nums">
                    {b.rowCount}
                    {b.result?.dealsCreated !== undefined ? ` (${b.result.dealsCreated} deals added)` : b.flaggedCount > 0 ? ` (${b.flaggedCount} to fix)` : ""}
                  </TableCell>
                  <TableCell label="Status">{STATUS[b.status] ?? b.status}</TableCell>
                  <TableCell label="Actions">{b.status === "applied" ? <UndoImportButton batchId={b.id} /> : null}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}
    </PageContainer>
  );
}
