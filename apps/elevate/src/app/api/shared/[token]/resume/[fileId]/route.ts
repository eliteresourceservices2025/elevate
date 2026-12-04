import type { Bucket } from "@/modules/documents/storage";
import { getDocumentStorage } from "@/modules/documents/storage";
import { PREVIEW_HTML_CSP, docxToPreviewBody, previewPage } from "@/modules/documents/docx";
import { guardShare, recordShareFileView, sharedFile } from "@/modules/talent-pool/share-public";

// A resume on a client link (no account). Shown in the page (a PDF as it is, a Word file rebuilt as safe plain HTML) or, with
// ?mode=download, a 60-second storage link. Only the file picked for someone the client may see now; anything else is a plain 404.
// Every view is audited (ids only); a view whose audit row cannot be written is not served.

const notFound = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export async function GET(request: Request, { params }: { params: Promise<{ token: string; fileId: string }> }) {
  const { token, fileId } = await params;
  const mode = new URL(request.url).searchParams.get("mode") === "download" ? "download" : "preview";
  try {
    const g = await guardShare(token);
    if (!g.ok) return g.reason === "busy" ? new Response("Too many requests", { status: 429, headers: { "Cache-Control": "no-store" } }) : notFound();
    const file = await sharedFile(g.share, fileId, "resume");
    if (!file) return notFound();
    const storage = getDocumentStorage();
    const bucket = file.bucket as Bucket;
    if (mode === "download") {
      const url = await storage.createSignedDownload(bucket, file.path, 60, file.fileName);
      await recordShareFileView(g.share.id, file, "download");
      return new Response(null, { status: 307, headers: { Location: url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
    }
    const bytes = await storage.read(bucket, file.path);
    if (!bytes) return notFound();
    const common = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "SAMEORIGIN", "Referrer-Policy": "no-referrer" };
    if (file.mimeType === DOCX) {
      const body = await docxToPreviewBody(bytes);
      if (body === null) return new Response("This file cannot be shown in the page. Download it instead.", { status: 415, headers: common });
      await recordShareFileView(g.share.id, file, "preview");
      return new Response(previewPage("Resume", body), { headers: { ...common, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": PREVIEW_HTML_CSP } });
    }
    if (file.mimeType !== "application/pdf") return notFound();
    await recordShareFileView(g.share.id, file, "preview");
    return new Response(Buffer.from(bytes), { headers: { ...common, "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="resume.pdf"`, "Content-Security-Policy": "frame-ancestors 'self'" } });
  } catch (error) {
    console.error("shared resume failed:", error instanceof Error ? error.name : "unknown error");
    return new Response("Something went wrong", { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
