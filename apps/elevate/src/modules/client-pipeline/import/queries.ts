import "server-only";
import { authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { loadImportPreview, recentImports } from "./service";

// Reads for the import pages: requireUser() and authorize("clientpipeline.import") first; the staged rows are decrypted only after.

export async function getImportPage() {
  const actor = await requireUser();
  await authorize(actor, "clientpipeline.import");
  return { recent: await recentImports() };
}

export async function getImportPreview(batchId: string) {
  const actor = await requireUser();
  await authorize(actor, "clientpipeline.import");
  return loadImportPreview(batchId);
}
