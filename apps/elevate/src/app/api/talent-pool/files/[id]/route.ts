import { ForbiddenError } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { writeAudit } from "@/modules/audit/write";
import { PREVIEW_HTML_CSP, docxToPreviewBody, previewPage } from "@/modules/documents/docx";
import { openPoolFile, type PoolFileMode } from "@/modules/talent-pool/files";

// A resume, portfolio or video resume of someone in the applicant pool, for signed-in people who may see the pool. ?mode=preview shows a
// PDF as it is or a Word file rebuilt as safe plain HTML; download and play redirect to a short storage link. Never a public link, never
// cached, and every view is audited (a video only at the start of a viewing, since a player asks for many ranges). A preview or download
// whose audit row cannot be written is not served; a video range is best effort, as a player asks for many.

const MODES = new Set<PoolFileMode>(["preview", "download", "play"]);
const notFound = () => new Response("Not found", { status: 404 });

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const viewer = await requireUser();
  const { id } = await params;
  const mode = (new URL(request.url).searchParams.get("mode") ?? "preview") as PoolFileMode;
  if (!MODES.has(mode)) return notFound();
  try {
    const file = await openPoolFile(viewer, id, mode);
    if (!file) return notFound();
    const audit = () => writeAudit({ actor: viewer, action: "pool.file_view", targetType: "pool_file", targetId: file.id, metadata: { applicantId: file.applicantId, mode } });

    if (file.kind === "play") {
      const range = request.headers.get("range");
      // Only the opening request of a viewing ("bytes=0-", or no range); Safari's "bytes=0-1" probe before it is not counted twice.
      if (!range || range.trim() === "bytes=0-") await audit().catch(() => {});
      return new Response(null, { status: 307, headers: { Location: file.url, "Cache-Control": "private, max-age=240", "X-Content-Type-Options": "nosniff" } }); // the link lives 300 s
    }
    await audit();
    if (file.kind === "download") return new Response(null, { status: 307, headers: { Location: file.url, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });

    const common = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "SAMEORIGIN" };
    if (file.kind === "docx") {
      const body = await docxToPreviewBody(file.bytes);
      if (body === null) return new Response("This file cannot be shown in the page. Download it instead.", { status: 415 });
      return new Response(previewPage("Applicant file", body), { headers: { ...common, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": PREVIEW_HTML_CSP } });
    }
    return new Response(Buffer.from(file.bytes), { headers: { ...common, "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="file.pdf"` } });
  } catch (error) {
    if (error instanceof ForbiddenError) return notFound();
    console.error("pool file view failed:", error instanceof Error ? error.name : "unknown error");
    return new Response("Something went wrong", { status: 500 });
  }
}
