import type { Bucket } from "@/modules/documents/storage";
import { getDocumentStorage } from "@/modules/documents/storage";
import { guardShare, recordShareFileView, sharedFile } from "@/modules/talent-pool/share-public";

// A video resume on a client link (no account): a redirect to a 5-minute storage link for the player. Only the video picked for someone
// the client may see now. Audited at the start of a viewing only (a player asks for many ranges), best effort.

const notFound = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request, { params }: { params: Promise<{ token: string; fileId: string }> }) {
  const { token, fileId } = await params;
  try {
    const g = await guardShare(token);
    if (!g.ok) return g.reason === "busy" ? new Response("Too many requests", { status: 429, headers: { "Cache-Control": "no-store" } }) : notFound();
    const file = await sharedFile(g.share, fileId, "video");
    if (!file) return notFound();
    const url = await getDocumentStorage().createSignedPlayback(file.bucket as Bucket, file.path, 300);
    const range = request.headers.get("range");
    if (!range || range.trim() === "bytes=0-") await recordShareFileView(g.share.id, file, "play").catch(() => {});
    return new Response(null, { status: 307, headers: { Location: url, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" } });
  } catch (error) {
    console.error("shared video failed:", error instanceof Error ? error.name : "unknown error");
    return new Response("Something went wrong", { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
