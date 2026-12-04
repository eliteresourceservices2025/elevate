import type { Metadata } from "next";
import { DEFAULT_TIMEZONE, formatInZone } from "@/lib/time";
import { SharedView } from "@/modules/talent-pool/components/shared-view";
import { guardShare, publicPeople, recordShareView } from "@/modules/talent-pool/share-public";

export const metadata: Metadata = { title: "Applicants for you" };
export const dynamic = "force-dynamic";

// A client's view of the applicants HR chose for them. The link alone is the key: an unknown, expired or turned-off link shows the
// same note, so a guess learns nothing. Each opening is counted and audited (ids only).
export default async function SharedPage({ params }: PageProps<"/shared/[token]">) {
  const { token } = await params;
  const g = await guardShare(token);
  if (!g.ok) {
    return (
      <div className="space-y-2 rounded-xl border bg-card p-6">
        <h1 className="text-xl font-bold">{g.reason === "busy" ? "Please wait a moment" : "This link is no longer available"}</h1>
        <p className="text-sm text-muted-foreground">
          {g.reason === "busy" ? "Too many requests came from your network. Try again in a few minutes." : "It may have expired or been turned off. Ask your contact at Elite Resource Services for a new link."}
        </p>
      </div>
    );
  }
  const { share } = g;
  const people = await publicPeople(share);
  await recordShareView(share.id);

  return (
    <>
      <div className="space-y-1">
        <h1 className="text-2xl font-bold">{share.title}</h1>
        <p className="text-sm text-muted-foreground">
          {people.length === 1 ? "1 applicant" : `${people.length} applicants`} chosen for you by Elite Resource Services · this link works until {formatInZone(share.expiresAt, DEFAULT_TIMEZONE, "MMM d, yyyy")}
        </p>
        {share.message ? <p className="max-w-3xl whitespace-pre-line pt-2 text-sm">{share.message}</p> : null}
      </div>
      {people.length === 0 ? (
        <div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">There is no one to show on this link right now. Ask your contact at Elite Resource Services.</div>
      ) : (
        <SharedView token={token} people={people} />
      )}
    </>
  );
}
