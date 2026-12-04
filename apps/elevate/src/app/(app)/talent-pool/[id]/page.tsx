import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CalendarPlus, CircleCheck, MessageSquarePlus, Pencil, ShieldCheck } from "lucide-react";
import { FormDialog } from "@/components/form-dialog";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/alert";
import { orNotFound } from "@/lib/or-not-found";
import { returnCrumb, safeReturnTo } from "@/lib/return-to";
import { formatInZone } from "@/lib/time";
import { ApplicantForm } from "@/modules/talent-pool/components/applicant-form";
import { EventForm, FollowUpForm } from "@/modules/talent-pool/components/interview-forms";
import { EventList, FollowUpList } from "@/modules/talent-pool/components/interview-list";
import { PoolFiles } from "@/modules/talent-pool/components/pool-files";
import { listApplicantInterviews } from "@/modules/talent-pool/interview-queries";
import { ArchiveButton, ConsentForm, EraseForm, FolderPicker, PassedChecksForm, StatusForm, WithdrawConsentButton } from "@/modules/talent-pool/components/profile-controls";
import { ConsentBadge, DecisionBadge, PassedChecksBadge, PoolStatusBadge, ShareStateBadge } from "@/modules/talent-pool/components/status-badge";
import { sharesForApplicant } from "@/modules/talent-pool/share-queries";
import { CONSENT_METHOD_LABELS, PASSED_CHECKS_LABEL, POOL_SOURCE_LABELS, POOL_STATUS_LABELS, passedChecks } from "@/modules/talent-pool/constants";
import { getPoolApplicant } from "@/modules/talent-pool/queries";

export const metadata: Metadata = { title: "Applicant" };

const day = (d: Date | null) => (d ? formatInZone(d, undefined, "MMM d, yyyy") : null);

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm break-words">{children ?? <span className="text-muted-foreground">-</span>}</dd>
    </div>
  );
}

function Section({ title, actions, children }: { title: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="space-y-3 rounded-xl border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-heading text-base font-semibold">{title}</h2>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

export default async function PoolApplicantPage({ params, searchParams }: PageProps<"/talent-pool/[id]">) {
  const { id } = await params;
  const back = returnCrumb(safeReturnTo((await searchParams).from)) ?? { label: "Applicant pool", href: "/talent-pool" };
  const data = await orNotFound(getPoolApplicant(id));
  if (!data) notFound();
  const { applicant: a, history, files, folders, memberOf, canManage, canErase, viewerZone } = data;
  const tracking = await orNotFound(listApplicantInterviews(id));
  if (!tracking) notFound();
  const canTrack = tracking.canInterview && !a.archived;
  const shares = await sharesForApplicant(id);
  // The consent date picker stops at the viewer's own today (their time zone, CLAUDE.md rule 8).
  const today = formatInZone(new Date(), viewerZone, "yyyy-MM-dd");
  const passed = passedChecks(a.status, history, { at: a.createdAt, byName: a.createdByName });

  return (
    <PageContainer width="wide">
      <PageHeader
        breadcrumbs={[back, { label: a.fullName }]}
        title={a.fullName}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <PoolStatusBadge status={a.status} />
            <ConsentBadge state={a.consentState} />
            {a.positions ? <span>{a.positions}</span> : null}
          </span>
        }
        actions={
          canManage ? (
            <>
              {a.archived ? null : (
                <>
                  <FormDialog label="Change status" title="Change status" description={`Now: ${POOL_STATUS_LABELS[a.status]}. Each change is kept in the history.`}>
                    <StatusForm applicantId={a.id} current={a.status} />
                  </FormDialog>
                  <FormDialog label="Edit details" icon={<Pencil aria-hidden />} variant="outline" title="Edit details" size="lg">
                    <ApplicantForm initial={{ ...a }} />
                  </FormDialog>
                </>
              )}
              <ArchiveButton applicantId={a.id} archived={a.archived} />
            </>
          ) : null
        }
      />

      {a.archived ? <Alert variant="muted">This person is archived. Restore them to change anything or share them with a client.</Alert> : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-6">
          <Section title="Details">
            <dl className="grid gap-4 sm:grid-cols-2">
              <Detail label="Email">{a.email}</Detail>
              <Detail label="Contact number">{a.phone}</Detail>
              <Detail label="Location">{a.location}</Detail>
              <Detail label="Positions they fit">{a.positions}</Detail>
              <Detail label="Where they came from">{a.source ? `${POOL_SOURCE_LABELS[a.source]}${a.sourceDetail ? ` (${a.sourceDetail})` : ""}` : a.sourceDetail}</Detail>
              <Detail label="Available to start">{a.available === null ? "Not asked yet" : `${a.available ? "Yes" : "No"}${a.availabilityCheckedAt ? `, asked ${day(a.availabilityCheckedAt)}` : ""}`}</Detail>
              <Detail label="BSN or RN">{a.bsnRn ? "Yes" : "No"}</Detail>
              <Detail label="DISC done">{a.discDone ? "Yes" : "No"}</Detail>
              <Detail label="Rate discussed">{a.offerNote}</Detail>
              <Detail label="Added">{`${day(a.createdAt)}${a.createdByName ? ` by ${a.createdByName}` : ""}`}</Detail>
            </dl>
            {a.notes ? (
              <div>
                <h3 className="text-xs font-medium text-muted-foreground">Notes</h3>
                <p className="mt-0.5 text-sm whitespace-pre-line">{a.notes}</p>
              </div>
            ) : null}
          </Section>

          <Section title="Files">
            {canManage && !a.archived ? <Alert variant="warning">Never upload client records or anything with patient details.</Alert> : null}
            <PoolFiles applicantId={a.id} files={files.map((f) => ({ ...f, added: day(f.createdAt) ?? "" }))} canManage={canManage && !a.archived} />
          </Section>

          <Section
            title="Interviews and system check"
            actions={
              canTrack ? (
                <FormDialog label="Schedule an interview" icon={<CalendarPlus aria-hidden />} variant="outline" triggerSize="sm" title="Schedule an interview" size="lg">
                  <EventForm applicantId={a.id} interviewers={tracking.interviewers} clients={tracking.clients} zoneLabel={viewerZone} />
                </FormDialog>
              ) : null
            }
          >
            <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 p-3 text-sm">
              {passed ? (
                <>
                  <PassedChecksBadge />
                  <span>
                    {PASSED_CHECKS_LABEL} · {day(passed.at)}
                    {passed.byName ? ` by ${passed.byName}` : ""}
                    {passed.note ? ` · ${passed.note}` : ""}
                  </span>
                </>
              ) : (
                <>
                  <span className="text-muted-foreground">Not yet: {PASSED_CHECKS_LABEL.toLowerCase()}.</span>
                  {canManage && !a.archived ? (
                    <FormDialog label={PASSED_CHECKS_LABEL} icon={<CircleCheck aria-hidden />} triggerSize="sm" title={PASSED_CHECKS_LABEL}>
                      <PassedChecksForm applicantId={a.id} />
                    </FormDialog>
                  ) : null}
                </>
              )}
            </div>
            <EventList applicantId={a.id} events={tracking.events} zone={viewerZone} canEdit={canTrack} interviewers={tracking.interviewers} clients={tracking.clients} />
          </Section>

          <Section
            title={`Follow-ups${tracking.followUps.length ? ` (${tracking.followUps.length})` : ""}`}
            actions={
              canTrack ? (
                <FormDialog label="Log a follow-up" icon={<MessageSquarePlus aria-hidden />} variant="outline" triggerSize="sm" title="Log a follow-up">
                  <FollowUpForm applicantId={a.id} today={today} />
                </FormDialog>
              ) : null
            }
          >
            <FollowUpList followUps={tracking.followUps} zone={viewerZone} />
          </Section>

          <Section title={`Client links${shares.length ? ` (${shares.length})` : ""}`}>
            {shares.length === 0 ? (
              <p className="text-sm text-muted-foreground">Not on a client link. To share them, tick them in the applicant pool and choose Share with a client.</p>
            ) : (
              <ul className="space-y-3">
                {shares.map((x) => (
                  <li key={x.shareId} className="flex flex-wrap items-center gap-2 text-sm">
                    <Link href={`/talent-pool/shares/${x.shareId}`} className="font-medium text-primary underline-offset-4 hover:underline">
                      {x.title}
                    </Link>
                    {x.clientName ? <span className="text-muted-foreground">{x.clientName}</span> : null}
                    <ShareStateBadge state={x.state} />
                    {x.answer ? <DecisionBadge decision={x.answer.decision} /> : <span className="text-muted-foreground">No answer yet</span>}
                    {x.answer?.note ? <span className="basis-full">{x.answer.note}</span> : null}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Status history">
            {history.length === 0 ? (
              <p className="text-sm text-muted-foreground">No changes yet. Started as {POOL_STATUS_LABELS[a.status]}.</p>
            ) : (
              <ol className="space-y-3">
                {history.map((h) => (
                  <li key={h.id} className="border-l-2 border-primary/30 pl-3 text-sm">
                    <p>
                      {h.fromStatus ? `${POOL_STATUS_LABELS[h.fromStatus]} to ` : ""}
                      <span className="font-medium">{POOL_STATUS_LABELS[h.toStatus]}</span>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatInZone(h.at, undefined, "MMM d, yyyy h:mm a")}
                      {h.byName ? ` by ${h.byName}` : ""}
                    </p>
                    {h.note ? <p className="mt-0.5 text-sm">{h.note}</p> : null}
                  </li>
                ))}
              </ol>
            )}
          </Section>
        </div>

        <div className="space-y-6">
          <Section
            title="Consent"
            actions={
              canManage && !a.archived ? (
                <>
                  <FormDialog label={a.consentState === "valid" ? "Record again" : "Record consent"} icon={<ShieldCheck aria-hidden />} variant={a.consentState === "valid" ? "outline" : "default"} triggerSize="sm" title="Record consent" description="Needed before you share this person with a client. It lasts 12 months.">
                    <ConsentForm applicantId={a.id} today={today} />
                  </FormDialog>
                  {a.consentState !== "missing" ? <WithdrawConsentButton applicantId={a.id} /> : null}
                </>
              ) : null
            }
          >
            {a.consentAt && a.consentMethod ? (
              <dl className="grid gap-3">
                <Detail label="Agreed">{`${day(a.consentAt)}, ${CONSENT_METHOD_LABELS[a.consentMethod].toLowerCase()}`}</Detail>
                <Detail label={a.consentState === "valid" ? "Lasts until" : "Expired on"}>{day(a.consentExpiresAt)}</Detail>
                {a.consentByName ? <Detail label="Recorded by">{a.consentByName}</Detail> : null}
              </dl>
            ) : (
              <p className="text-sm text-muted-foreground">Not recorded. Ask them before sharing their profile with a client.</p>
            )}
          </Section>

          <Section title="Folders">
            {canManage && !a.archived ? (
              <FolderPicker applicantId={a.id} folders={folders} memberOf={memberOf} />
            ) : memberOf.length ? (
              <ul className="list-disc pl-5 text-sm">
                {folders
                  .filter((f) => memberOf.includes(f.id))
                  .map((f) => (
                    <li key={f.id}>{f.name}</li>
                  ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Not in a folder.</p>
            )}
          </Section>

          {canErase ? (
            <Section title="Privacy request">
              <p className="text-sm text-muted-foreground">If they ask us to remove their details, erase them here.</p>
              <FormDialog label="Erase personal data" variant="outline" triggerSize="sm" title="Erase personal data" description="For a privacy request.">
                <EraseForm applicantId={a.id} />
              </FormDialog>
            </Section>
          ) : null}
        </div>
      </div>
    </PageContainer>
  );
}
