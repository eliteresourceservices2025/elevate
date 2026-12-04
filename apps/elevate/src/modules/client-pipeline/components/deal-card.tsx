"use client";

import { BellRing, Briefcase, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useAsk } from "@/components/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDateOnly } from "@/lib/time";
import { useRun } from "@/modules/recruiting/components/use-run";
import { archiveDeal, createOpeningFromDeal, removePlacement, setFollowUp } from "../actions";
import { STATUS_LABELS } from "../constants";
import type { DealView } from "../queries";
import { DealStatusChip } from "./deal-status-chip";
import { EditDealDialog } from "./pipeline-forms";
import { StatusDialog, type PipelineOptions } from "./status-dialog";

/** One deal on the client's page: what is asked for, where it stands, who was placed, the follow-up date and the full history. */
export function DealCard({ deal, prospectId, hasClient, hasTimeZone, options, today }: { deal: DealView; prospectId: string; hasClient: boolean; hasTimeZone: boolean; options: PipelineOptions; today: string }) {
  const { run, pending, router } = useRun();
  const ask = useAsk();
  const [followUp, setFollowUpValue] = useState(deal.nextFollowUpDate ?? "");

  return (
    <article className="space-y-4 rounded-xl border bg-card p-4" aria-labelledby={`deal-${deal.dealId}`}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 id={`deal-${deal.dealId}`} className="text-lg font-semibold">
            {deal.roleTitle}
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <DealStatusChip status={deal.status} note={deal.waitingNote} />
            <span className="text-muted-foreground">since {formatDateOnly(deal.statusOn)}</span>
            <span className="tabular-nums">
              {deal.placedCount} of {deal.vas} {deal.vas === "1" ? "VA" : "VAs"} placed
            </span>
            {deal.expectedStartDate ? <span className="text-muted-foreground">Start {formatDateOnly(deal.expectedStartDate)}</span> : null}
            {deal.followUp ? (
              <Badge variant="warning" className="gap-1">
                <BellRing className="size-3" aria-hidden />
                {deal.followUp === "due" ? "Follow-up due" : "Waiting too long"}
              </Badge>
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <StatusDialog deal={{ dealId: deal.dealId, businessName: deal.businessName, roleTitle: deal.roleTitle, status: deal.status, hasClient, hasTimeZone }} options={options} today={today} />
          <EditDealDialog
            prospectId={prospectId}
            dealId={deal.dealId}
            initial={{ roleTitle: deal.roleTitle, roleNotes: deal.roleNotes ?? "", vaCount: deal.vas, expectedStartDate: deal.expectedStartDate ?? "", nextFollowUpDate: deal.nextFollowUpDate ?? "" }}
          />
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={async () => {
              if (!(await ask(`Archive the deal "${deal.roleTitle}"? It leaves the pipeline; its history is kept.`, { confirmLabel: "Archive deal" }))) return;
              run(() => archiveDeal({ dealId: deal.dealId }), "Deal archived.");
            }}
          >
            Archive
          </Button>
        </div>
      </header>

      {deal.roleNotes ? <p className="whitespace-pre-wrap text-sm">{deal.roleNotes}</p> : null}

      <div className="grid gap-4 md:grid-cols-2">
        <section aria-label="Follow-up and recruiting" className="space-y-3">
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              run(() => setFollowUp({ dealId: deal.dealId, nextFollowUpDate: followUp }), followUp ? "Follow-up date set. You get a reminder that day." : "Follow-up date cleared.");
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor={`fu-${deal.dealId}`}>Next follow-up</Label>
              <Input id={`fu-${deal.dealId}`} type="date" value={followUp} onChange={(e) => setFollowUpValue(e.target.value)} className="w-44" />
            </div>
            <Button type="submit" variant="outline" size="sm" disabled={pending || followUp === (deal.nextFollowUpDate ?? "")}>
              Save date
            </Button>
          </form>

          <div className="space-y-1 text-sm">
            <p className="font-medium">Recruiting</p>
            {deal.opening && options.canOpenRecruiting ? (
              <Link href={`/recruiting/${deal.opening.id}`} className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline">
                <Briefcase className="size-4" aria-hidden />
                {deal.opening.title} ({deal.opening.status})
              </Link>
            ) : deal.opening ? (
              <p className="inline-flex items-center gap-1">
                <Briefcase className="size-4" aria-hidden />
                {deal.opening.title} ({deal.opening.status}){deal.opening.status === "draft" ? ". HR or a recruiter publishes it." : null}
              </p>
            ) : deal.canMakeOpening ? (
              <Button
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={async () => {
                  if (!(await ask("Create a draft job opening in Recruiting for this deal? It uses the role as its title; HR or a recruiter writes the public description and publishes it.", { confirmLabel: "Create draft opening" }))) return;
                  run(() => createOpeningFromDeal({ dealId: deal.dealId }), "Draft opening created.", (d) => (d?.openingId && options.canOpenRecruiting ? router.push(`/recruiting/${d.openingId}/edit`) : router.refresh()));
                }}
              >
                <Briefcase className="size-4" aria-hidden />
                Create recruiting opening
              </Button>
            ) : (
              <p className="text-muted-foreground">An opening can be made once the contract is signed.</p>
            )}
          </div>

          <div className="space-y-1 text-sm">
            <p className="font-medium">VAs placed</p>
            {deal.placements.length === 0 ? (
              <p className="text-muted-foreground">Nobody yet. Choose Placed under Change status.</p>
            ) : (
              <ul className="space-y-1">
                {deal.placements.map((p) => (
                  <li key={p.id} className="flex items-center gap-2">
                    {p.employeeId && options.canOpenPeople ? (
                      <Link href={`/people/${p.employeeId}`} className="text-primary underline-offset-4 hover:underline">
                        {p.name ?? "Someone"}
                      </Link>
                    ) : p.employeeId ? (
                      <span>{p.name ?? "Someone"}</span>
                    ) : (
                      <span>
                        {p.note} <span className="text-xs text-muted-foreground">(from the spreadsheet; add them from People with Change status)</span>
                      </span>
                    )}
                    {p.employeeId && options.canAssignClients && hasClient ? (
                      <Link href={`/people/${p.employeeId}?tab=employment`} className="text-xs text-primary underline-offset-4 hover:underline">
                        Assign to client<span className="sr-only"> ({p.name ?? "this VA"}, Employment tab)</span>
                      </Link>
                    ) : null}
                    <button
                      type="button"
                      className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
                      aria-label={`Remove ${p.name ?? p.note ?? "this placement"}`}
                      disabled={pending}
                      onClick={async () => {
                        if (!(await ask("Remove this placement? The history keeps that it was recorded.", { confirmLabel: "Remove placement" }))) return;
                        run(() => removePlacement({ placementId: p.id }), "Placement removed.");
                      }}
                    >
                      <X className="size-4" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section aria-label="History">
          <p className="mb-2 text-sm font-medium">History</p>
          <ol className="space-y-3 border-l pl-4">
            {deal.timeline.map((t) => (
              <li key={t.id} className="relative text-sm">
                <span aria-hidden className="absolute top-1.5 -left-[1.3rem] size-2 rounded-full bg-primary" />
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{STATUS_LABELS[t.status]}</span>
                  <span className="text-muted-foreground">{formatDateOnly(t.happenedOn)}</span>
                </div>
                {t.note ? <p className="whitespace-pre-wrap text-muted-foreground">{t.note}</p> : null}
                <p className="text-xs text-muted-foreground">Recorded by {t.recordedBy}</p>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </article>
  );
}
