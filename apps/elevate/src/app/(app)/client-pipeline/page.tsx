import type { Metadata } from "next";
import Link from "next/link";
import { BellRing, Handshake, LayoutGrid, Table2, Upload } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { PagerLinks } from "@/components/pager";
import { SelectField, TextField } from "@/components/form-fields";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { clientTimeZones } from "@/lib/client-time-zones";
import { orNotFound } from "@/lib/or-not-found";
import { parsePaging } from "@/lib/pagination";
import { formatDateOnly } from "@/lib/time";
import { cn } from "@/lib/utils";
import { DEAL_STATUSES, STATUS_LABELS, isOpenStatus } from "@/modules/client-pipeline/constants";
import { DealStatusChip } from "@/modules/client-pipeline/components/deal-status-chip";
import { DealsBoard } from "@/modules/client-pipeline/components/deals-board";
import { FollowUpQuick } from "@/modules/client-pipeline/components/follow-up-quick";
import { NewProspectDialog } from "@/modules/client-pipeline/components/pipeline-forms";
import { PIPELINE_SORTS, PIPELINE_SORT_LABELS, filtersToQuery, parsePipelineFilters } from "@/modules/client-pipeline/filters";
import { getPipeline, getPipelineOptions } from "@/modules/client-pipeline/queries";

export const metadata: Metadata = { title: "Client pipeline" };

const BASE = "/client-pipeline";

const href = (query: Record<string, string | undefined>) => {
  const qs = new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => e[1] !== undefined)).toString();
  return qs ? `${BASE}?${qs}` : BASE;
};

function Stat({ label, value, tone }: { label: string; value: string | number; tone?: "warning" }) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className={cn("mt-1 text-2xl font-semibold tabular-nums", tone === "warning" && Number(value) > 0 ? "text-warning" : undefined)}>{value}</p>
    </div>
  );
}

export default async function ClientPipelinePage({ searchParams }: PageProps<"/client-pipeline">) {
  const sp = await searchParams;
  const filters = parsePipelineFilters(sp);
  const paging = parsePaging({ page: sp.page, size: sp.size });
  const data = await orNotFound(getPipeline(filters, paging)); // authorize("clientpipeline.view") inside
  const options = await getPipelineOptions(); // the same three roles edit
  const query = filtersToQuery(filters);
  const filtering = Object.entries(query).some(([k, v]) => k !== "view" && v !== undefined);
  const timeZones = clientTimeZones(Intl.supportedValuesOf("timeZone"));

  return (
    <PageContainer width={filters.view === "board" ? "canvas" : "full"}>
      <PageHeader
        title="Client pipeline"
        description="Prospective and current clients, where each VA deal stands, and who needs a follow-up."
        actions={
          <>
            <Link href={`${BASE}/import`} className={buttonVariants({ variant: "outline" })}>
              <Upload className="size-4" aria-hidden />
              Import spreadsheet
            </Link>
            <NewProspectDialog timeZones={timeZones} industries={data.industries} />
          </>
        }
      />

      <section aria-label="Summary" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Active deals" value={data.summary.activeDeals} />
        <Stat label="VAs needed" value={data.summary.vasNeeded} />
        <Stat label="VAs placed (last 90 days)" value={data.summary.vasPlaced90} />
        <Link href={href({ ...query, followup: "1", page: undefined })} className="rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
          <Stat label="Need a follow-up" value={data.summary.needFollowUp} tone="warning" />
        </Link>
      </section>

      <form method="get" action={BASE} className="space-y-3 rounded-xl border bg-card p-4" aria-label="Filter deals">
        {filters.view === "board" ? <input type="hidden" name="view" value="board" /> : null}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <TextField id="cp-q" name="q" label="Search" defaultValue={filters.q} maxLength={100} placeholder="Client, contact or role" />
          <SelectField id="cp-status-f" name="status" label="Status" defaultValue={filters.status}>
            <option value="open">Open deals</option>
            <option value="all">All, closed too</option>
            {DEAL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </SelectField>
          <SelectField id="cp-industry-f" name="industry" label="Industry" defaultValue={filters.industry ?? ""}>
            <option value="">Any industry</option>
            {data.industries.map((i) => (
              <option key={i} value={i}>
                {i}
              </option>
            ))}
          </SelectField>
          <SelectField id="cp-sort" name="sort" label="Sort" defaultValue={filters.sort}>
            {PIPELINE_SORTS.map((s) => (
              <option key={s} value={s}>
                {PIPELINE_SORT_LABELS[s]}
              </option>
            ))}
          </SelectField>
          <div className="flex items-end gap-2">
            <Button type="submit">Apply</Button>
            {filtering ? (
              <Link href={href({ view: query.view })} className={buttonVariants({ variant: "ghost" })}>
                Reset
              </Link>
            ) : null}
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="followup" value="1" defaultChecked={filters.followUpOnly} className="size-4" />
          Only deals that need a follow-up
        </label>
      </form>

      <nav aria-label="View" className="flex gap-1">
        {(
          [
            ["table", "Table", Table2],
            ["board", "Board", LayoutGrid],
          ] as const
        ).map(([key, label, Icon]) => (
          <Link
            key={key}
            href={href({ ...query, view: key === "table" ? undefined : key, page: undefined })}
            aria-current={filters.view === key ? "page" : undefined}
            className={buttonVariants({ variant: filters.view === key ? "secondary" : "ghost", size: "sm" })}
          >
            <Icon className="size-4" aria-hidden />
            {label}
          </Link>
        ))}
      </nav>

      {data.rows.length === 0 ? (
        <EmptyState
          icon={Handshake}
          title={filtering ? "No deals match" : "Add your first client"}
          description={filtering ? "Try other filters, or show closed deals too." : "Add a client and its first request, or import the spreadsheet you use today."}
        />
      ) : filters.view === "board" ? (
        <>
          <p className="text-sm text-muted-foreground">
            Placed and no longer interested show the last 90 days.{" "}
            <Link href={href({ ...query, view: undefined, status: "all", page: undefined })} className="text-primary underline-offset-4 hover:underline">
              See every deal, older ones too, in the table
            </Link>
          </p>
          <DealsBoard deals={data.rows} canEdit options={options} today={data.today} />
        </>
      ) : (
        <>
          <Table stack>
            <TableHeader>
              <TableRow>
                <TableHead>Client</TableHead>
                <TableHead>Role</TableHead>
                <TableHead className="text-right">VAs placed / needed</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Since</TableHead>
                <TableHead>VA placed or next step</TableHead>
                <TableHead>Follow-up</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((r) => (
                <TableRow key={r.dealId}>
                  <TableCell label="Client" className="font-medium">
                    <Link href={`${BASE}/${r.prospectId}`} className="text-primary underline-offset-4 hover:underline">
                      {r.businessName}
                    </Link>
                    {r.industry ? <span className="block text-xs font-normal text-muted-foreground">{r.industry}</span> : null}
                  </TableCell>
                  <TableCell label="Role">{r.roleTitle}</TableCell>
                  <TableCell label="VAs placed / needed" className="text-right tabular-nums">
                    {r.placedCount} / {r.vas}
                  </TableCell>
                  <TableCell label="Status">
                    <DealStatusChip status={r.status} note={r.waitingNote} />
                  </TableCell>
                  <TableCell label="Since">{formatDateOnly(r.statusOn)}</TableCell>
                  <TableCell label="VA placed or next step">
                    {r.placedNames.length > 0 ? r.placedNames.join(", ") : null}
                    {r.followUp ? (
                      <Badge variant="warning" className="gap-1">
                        <BellRing className="size-3" aria-hidden />
                        {r.followUp === "due" ? "Follow-up due" : "Waiting too long"}
                      </Badge>
                    ) : r.placedNames.length === 0 ? (
                      <span className="text-muted-foreground">-</span>
                    ) : null}
                  </TableCell>
                  <TableCell label="Follow-up">
                    {isOpenStatus(r.status) ? <FollowUpQuick dealId={r.dealId} label={`${r.businessName}, ${r.roleTitle}`} date={r.nextFollowUpDate} /> : <span className="text-muted-foreground">-</span>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <PagerLinks info={data.info} basePath={BASE} query={query} label="deals" />
        </>
      )}
    </PageContainer>
  );
}
