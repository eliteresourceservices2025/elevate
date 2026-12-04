import { NextResponse } from "next/server";
import { ActionFailure } from "@/lib/run-action";
import { ShareBusyError, guardShare, recordShareResponse } from "@/modules/talent-pool/share-public";
import { shareResponseSchema } from "@/modules/talent-pool/validators";

// A client's answer on a link (no account): "Interview this person" or "Not a fit", with an optional note and name. Limited per address
// and per link; the person must be someone the client may see now. HR is told without the person's name or the note.

const json = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  try {
    const g = await guardShare(token);
    if (!g.ok) return g.reason === "busy" ? json({ ok: false, error: "Too many requests. Please wait a few minutes and try again." }, 429) : json({ ok: false, error: "This link is no longer available." }, 404);
    const body = await request.json().catch(() => null);
    const parsed = shareResponseSchema.safeParse(body);
    if (!parsed.success) return json({ ok: false, error: parsed.error.issues[0]?.message ?? "Check your answer and try again." }, 400);
    await recordShareResponse(g.share, parsed.data);
    return json({ ok: true });
  } catch (error) {
    if (error instanceof ShareBusyError) return json({ ok: false, error: error.message }, 429);
    if (error instanceof ActionFailure) return json({ ok: false, error: error.message }, 400);
    console.error("shared respond failed:", error instanceof Error ? error.name : "unknown error");
    return json({ ok: false, error: "Something went wrong. Please try again." }, 500);
  }
}
