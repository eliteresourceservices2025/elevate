import type { Metadata } from "next";
import Link from "next/link";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { FormDialog } from "@/components/form-dialog";
import { SelectField, TextField } from "@/components/form-fields";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { orNotFound } from "@/lib/or-not-found";
import { listAddress, withReturn } from "@/lib/return-to";
import { formatDual, formatInZone } from "@/lib/time";
import { OutcomeForm } from "@/modules/talent-pool/components/interview-forms";
import { Place } from "@/modules/talent-pool/components/interview-list";
import { OutcomeBadge } from "@/modules/talent-pool/components/status-badge";
import { POOL_EVENT_KINDS, POOL_EVENT_KIND_LABELS, POOL_OUTCOME_LABELS, type PoolEventKind } from "@/modules/talent-pool/constants";
import { listInterviewDay } from "@/modules/talent-pool/interview-queries";

export const metadata: Metadata = { title: "Pool interviews" };

const BASE = "/talent-pool/interviews";
const first = (v: unknown): string => (Array.isArray(v) ? first(v[0]) : typeof v === "string" ? v : "");

export default async function PoolInterviewsPage({ searchParams }: PageProps<"/talent-pool/interviews">) {
  const sp = await searchParams;
  const kindRaw = first(sp.kind);
  const kind = (POOL_EVENT_KINDS as readonly string[]).includes(kindRaw) ? (kindRaw as PoolEventKind) : null;
  const data = await orNotFound(listInterviewDay({ day: first(sp.day) || null, kind }));
  const dayAddress = (day: string) => listAddress(BASE, { day: day === data.today ? undefined : day, kind: kind ?? undefined });
  const here = dayAddress(data.day);
  const dayLabel = formatInZone(new Date(`${data.day}T12:00:00Z`), "UTC", "EEEE, MMMM d, yyyy");

  return (
    <PageContainer width="full">
      <PageHeader
        breadcrumbs={[{ label: "Applicant pool", href: "/talent-pool" }, { label: "Interviews" }]}
        title="Pool interviews"
        description={`Interviews and system checks for people in the applicant pool. Times are in your time zone (${data.viewerZone}), with Manila alongside.`}
      />

      <div className="flex flex-wrap items-end justify-between gap-3">
        <nav aria-label="Days" className="flex flex-wrap items-center gap-2">
          <Link href={dayAddress(data.prevDay)} className={buttonVariants({ variant: "outline", size: "sm" })}>
            <ChevronLeft aria-hidden /> Previous day
          </Link>
          {data.day !== data.today ? (
            <Link href={dayAddress(data.today)} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Today
            </Link>
          ) : null}
          <Link href={dayAddress(data.nextDay)} className={buttonVariants({ variant: "outline", size: "sm" })}>
            Next day <ChevronRight aria-hidden />
          </Link>
        </nav>
        <form method="get" action={BASE} className="flex flex-wrap items-end gap-2" aria-label="Choose a day">
          <TextField id="pi-day" name="day" label="Day" type="date" defaultValue={data.day} />
          <SelectField id="pi-kind" name="kind" label="Show" defaultValue={kind ?? ""}>
            <option value="">Everything</option>
            {POOL_EVENT_KINDS.map((k) => (
              <option key={k} value={k}>
                {POOL_EVENT_KIND_LABELS[k]}s
              </option>
            ))}
          </SelectField>
          <Button type="submit">Show</Button>
        </form>
      </div>

      <h2 className="font-heading text-lg font-semibold">
        {dayLabel}
        {data.day === data.today ? <span className="ml-2 text-sm font-normal text-muted-foreground">Today</span> : null}
      </h2>

      {data.capped ? <Alert variant="warning">Showing the first {data.events.length}. Choose one kind under Show to see the rest.</Alert> : null}

      {data.events.length === 0 ? (
        <EmptyState icon={CalendarDays} title="Nothing on this day" description="Schedule interviews and system checks from a person's page in the applicant pool." />
      ) : (
        <Table stack>
          <TableHeader>
            <TableRow>
              <TableHead>Time</TableHead>
              <TableHead>Applicant</TableHead>
              <TableHead>What</TableHead>
              <TableHead>Interviewer</TableHead>
              <TableHead>Client or place</TableHead>
              <TableHead>Outcome</TableHead>
              {data.canInterview ? (
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.events.map((e) => {
              const t = formatDual(e.startsAt, { zone: data.viewerZone, pattern: "h:mm a" });
              const manilaDay = formatInZone(e.startsAt, "Asia/Manila", "yyyy-MM-dd");
              return (
                <TableRow key={e.id}>
                  <TableCell label="Time" className="whitespace-nowrap">
                    <span className="font-medium">{t.primary}</span>
                    <span className="block text-xs text-muted-foreground">
                      {t.secondary} Manila{manilaDay !== data.day ? `, ${formatInZone(e.startsAt, "Asia/Manila", "MMM d")}` : ""} · {e.minutes} min
                    </span>
                  </TableCell>
                  <TableCell label="Applicant" className="min-w-40 whitespace-normal">
                    <Link href={withReturn(`/talent-pool/${e.applicantId}`, here)} className="font-medium text-primary underline-offset-4 hover:underline">
                      {e.fullName}
                    </Link>
                    {e.positions ? <span className="block text-xs text-muted-foreground">{e.positions}</span> : null}
                  </TableCell>
                  <TableCell label="What">{POOL_EVENT_KIND_LABELS[e.kind]}</TableCell>
                  <TableCell label="Interviewer" className="whitespace-normal">
                    {e.interviewerName ?? <span className="text-muted-foreground">-</span>}
                  </TableCell>
                  <TableCell label="Client or place" className="max-w-64 whitespace-normal">
                    {e.clientName ? <span className="block">{e.clientName}</span> : null}
                    {e.location ? <Place value={e.location} /> : e.clientName ? null : <span className="text-muted-foreground">-</span>}
                  </TableCell>
                  <TableCell label="Outcome" className="whitespace-normal">
                    <OutcomeBadge outcome={e.outcome} />
                    {e.remarks ? <span className="mt-1 block text-xs text-muted-foreground">{e.remarks}</span> : null}
                  </TableCell>
                  {data.canInterview ? (
                    <TableCell label="Actions">
                      <FormDialog label="Record outcome" triggerSize="sm" variant="outline" title={`Record outcome for ${e.fullName}`} description={`${POOL_EVENT_KIND_LABELS[e.kind]}, now ${POOL_OUTCOME_LABELS[e.outcome].toLowerCase()}.`}>
                        <OutcomeForm eventId={e.id} kind={e.kind} current={e.outcome} />
                      </FormDialog>
                    </TableCell>
                  ) : null}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </PageContainer>
  );
}
