import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/alert";
import { orNotFound } from "@/lib/or-not-found";
import { PipelineImportPreview } from "@/modules/client-pipeline/components/import-views";
import { getImportPreview } from "@/modules/client-pipeline/import/queries";

export const metadata: Metadata = { title: "Check the import" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function PipelineImportPreviewPage({ params }: PageProps<"/client-pipeline/import/[batchId]">) {
  const { batchId } = await params;
  if (!UUID.test(batchId)) notFound();
  const data = await orNotFound(getImportPreview(batchId)); // authorize("clientpipeline.import") inside
  if (!data) notFound();
  return (
    <PageContainer width="full">
      <PageHeader
        title="Check the import"
        description={`${data.batch.fileName}: each row becomes a deal; rows with the same client name go under one client.`}
        breadcrumbs={[{ label: "Client pipeline", href: "/client-pipeline" }, { label: "Import", href: "/client-pipeline/import" }, { label: "Check" }]}
      />
      {data.batch.status !== "preview" ? (
        <Alert variant="muted">This upload was already {data.batch.status === "applied" ? "imported" : data.batch.status}. Its rows are no longer kept.</Alert>
      ) : (
        <PipelineImportPreview batchId={data.batch.id} rows={data.rows} />
      )}
    </PageContainer>
  );
}
