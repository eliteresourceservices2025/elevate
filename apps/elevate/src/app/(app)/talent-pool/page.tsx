import type { Metadata } from "next";
import Link from "next/link";
import { ArrowDown, ArrowUp, CalendarClock, Link2, FolderOpen, FolderPlus, LayoutGrid, Plus, Table2, Users, Video } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { FormDialog } from "@/components/form-dialog";
import { SelectField, TextField } from "@/components/form-fields";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { PagerLinks } from "@/components/pager";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { orNotFound } from "@/lib/or-not-found";
import { DEFAULT_PAGE_SIZE, parsePaging } from "@/lib/pagination";
import { listAddress, withReturn } from "@/lib/return-to";
import { formatInZone } from "@/lib/time";
import { cn } from "@/lib/utils";
import { ApplicantForm } from "@/modules/talent-pool/components/applicant-form";
import { ArchiveFolderButton, FolderForm } from "@/modules/talent-pool/components/folder-forms";
import { PoolBulkBar } from "@/modules/talent-pool/components/pool-bulk-bar";
import { ConsentBadge, OutcomeBadge, PoolStatusBadge } from "@/modules/talent-pool/components/status-badge";
import { POOL_SOURCES, POOL_SOURCE_LABELS, POOL_STATUSES, POOL_STATUS_LABELS } from "@/modules/talent-pool/constants";
import { DEFAULT_DIR, isFiltering, parsePoolFilters, poolFiltersToQuery, type PoolFilters, type PoolSort } from "@/modules/talent-pool/filters";
import { listClientChoices, listPoolApplicants, type PoolRow } from "@/modules/talent-pool/queries";
import { activeShareChoices } from "@/modules/talent-pool/share-queries";

export const metadata: Metadata = { title: "Applicant pool" };

const BASE = "/talent-pool";
const BULK_FORM = "pool-bulk-form";

const href = (f: PoolFilters, change: Partial<PoolFilters>) => listAddress(BASE, poolFiltersToQuery({ ...f, ...change }));

function SortHead({ filters, sort, children }: { filters: PoolFilters; sort: PoolSort; children: React.ReactNode }) {
  const active = filters.sort === sort;
  const nextDir = active ? (filters.dir === "asc" ? "desc" : "asc") : DEFAULT_DIR[sort];
  const Icon = filters.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <TableHead aria-sort={active ? (filters.dir === "asc" ? "ascending" : "descending") : undefined}>
      <Link href={href(filters, { sort, dir: nextDir })} className="inline-flex items-center gap-1 underline-offset-4 hover:underline">
        {children}
        {active ? <Icon aria-hidden className="size-3.5" /> : null}
        <span className="sr-only">{active ? `, sorted ${filters.dir === "asc" ? "A to Z or oldest first" : "Z to A or newest first"}` : ", sort by this"}</span>
      </Link>
    </TableHead>
  );
}

function Yes({ on }: { on: boolean | null }) {
  if (on === null) return <span className="text-muted-foreground">Not asked</span>;
  return <span>{on ? "Yes" : "No"}</span>;
}

export default async function TalentPoolPage({ searchParams }: PageProps<"/talent-pool">) {
  const sp = await searchParams;
  const filters = parsePoolFilters(sp);
  const paging = parsePaging({ page: sp.page, size: sp.size });
  const data = await orNotFound(listPoolApplicants(filters, paging));
  const clients = data.canManage ? await listClientChoices() : [];
  // pool.share is given to the same roles as pool.manage.
  const shares = data.canManage ? await activeShareChoices() : [];
  const query = poolFiltersToQuery(filters);
  const here = listAddress(BASE, { ...query, page: data.info.page > 1 ? data.info.page : undefined, size: paging.pageSize !== DEFAULT_PAGE_SIZE ? paging.pageSize : undefined });
  const filtering = isFiltering(filters);
  const folderName = new Map(data.folders.map((f) => [f.id, f.name]));
  const currentFolder = filters.folderId ? data.folders.find((f) => f.id === filters.folderId) : undefined;
  const profile = (r: PoolRow) => withReturn(`${BASE}/${r.id}`, here);

  return (
    <PageContainer width="full">
      <PageHeader
        title="Applicant pool"
        description="People ready to put forward to clients, with their status, consent and folders."
        actions={
          <>
            <Link href="/talent-pool/interviews" className={buttonVariants({ variant: "outline" })}>
              <CalendarClock aria-hidden /> Interviews
            </Link>
            <Link href="/talent-pool/shares" className={buttonVariants({ variant: "outline" })}>
              <Link2 aria-hidden /> Client links
            </Link>
            {data.canManage ? (
              <FormDialog label="Add applicant" icon={<Plus aria-hidden />} title="Add an applicant" description="They start in the pool with the status you choose. Record their consent before sharing them with a client." size="lg">
                <ApplicantForm />
              </FormDialog>
            ) : null}
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <nav aria-label="Folders" className="space-y-2">
          <ul className="space-y-1 rounded-xl border bg-card p-2 text-sm">
            <li>
              <Link href={href(filters, { folderId: null })} aria-current={!filters.folderId ? "page" : undefined} className={cn("flex items-center justify-between rounded-md px-2 py-1.5 pointer-coarse:min-h-11", !filters.folderId ? "bg-primary/10 font-semibold text-primary" : "hover:bg-muted")}>
                <span className="flex items-center gap-2">
                  <Users aria-hidden className="size-4" /> All applicants
                </span>
              </Link>
            </li>
            {data.folders.map((f) => (
              <li key={f.id}>
                <Link href={href(filters, { folderId: f.id })} aria-current={filters.folderId === f.id ? "page" : undefined} className={cn("flex items-center justify-between gap-2 rounded-md px-2 py-1.5 pointer-coarse:min-h-11", filters.folderId === f.id ? "bg-primary/10 font-semibold text-primary" : "hover:bg-muted")}>
                  <span className="flex min-w-0 items-center gap-2">
                    <FolderOpen aria-hidden className="size-4 shrink-0" />
                    <span className="truncate">{f.name}</span>
                  </span>
                  <span className="tabular-nums text-muted-foreground">{f.count}</span>
                </Link>
              </li>
            ))}
          </ul>
          {data.canManage ? (
            <FormDialog label="New folder" icon={<FolderPlus aria-hidden />} variant="outline" triggerSize="sm" title="New folder" description="Group people by client or by role. One person can be in several folders.">
              <FolderForm clients={clients} />
            </FormDialog>
          ) : null}
          {data.canManage && currentFolder ? (
            <div className="flex flex-wrap gap-1">
              <FormDialog label="Edit folder" variant="outline" triggerSize="sm" title="Edit folder" description="Rename it or change its client.">
                <FolderForm clients={clients} initial={{ id: currentFolder.id, name: currentFolder.name, clientId: currentFolder.clientId }} />
              </FormDialog>
              <ArchiveFolderButton id={currentFolder.id} name={currentFolder.name} />
            </div>
          ) : null}
        </nav>

        <div className="min-w-0 space-y-4">
          <form method="get" action={BASE} className="space-y-3 rounded-xl border bg-card p-4" aria-label="Filter applicants">
            {filters.folderId ? <input type="hidden" name="folder" value={filters.folderId} /> : null}
            {filters.view === "cards" ? <input type="hidden" name="view" value="cards" /> : null}
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <TextField id="tp-q" name="q" label="Search" defaultValue={filters.q} maxLength={100} placeholder="Name, email, phone or position" />
              <SelectField id="tp-status" name="status" label="Status" defaultValue={filters.status ?? ""}>
                <option value="">Any status</option>
                {POOL_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {POOL_STATUS_LABELS[s]}
                  </option>
                ))}
              </SelectField>
              <SelectField id="tp-consent" name="consent" label="Consent" defaultValue={filters.consent ?? ""}>
                <option value="">Any</option>
                <option value="valid">On file</option>
                <option value="missing">Missing or expired</option>
              </SelectField>
              <div className="flex items-end gap-2">
                <Button type="submit">Apply filters</Button>
                {filtering ? (
                  <Link href={listAddress(BASE, { folder: filters.folderId ?? undefined, view: filters.view === "cards" ? "cards" : undefined })} className={buttonVariants({ variant: "ghost" })}>
                    Reset
                  </Link>
                ) : null}
              </div>
            </div>
            <details open={Boolean(filters.source || filters.bsnRn || filters.available || filters.vr || filters.sc || filters.archived)} className="group">
              <summary className="cursor-pointer text-sm font-medium text-primary">More filters</summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <SelectField id="tp-source" name="source" label="Where they came from" defaultValue={filters.source ?? ""}>
                  <option value="">Any source</option>
                  {POOL_SOURCES.map((s) => (
                    <option key={s} value={s}>
                      {POOL_SOURCE_LABELS[s]}
                    </option>
                  ))}
                </SelectField>
                <SelectField id="tp-available" name="available" label="Available to start" defaultValue={filters.available ?? ""}>
                  <option value="">Any</option>
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                  <option value="unknown">Not asked</option>
                </SelectField>
                <SelectField id="tp-vr" name="vr" label="Video resume" defaultValue={filters.vr ?? ""}>
                  <option value="">Any</option>
                  <option value="yes">Has a video</option>
                  <option value="no">No video yet</option>
                </SelectField>
                <SelectField id="tp-sc" name="sc" label="System check" defaultValue={filters.sc ?? ""}>
                  <option value="">Any</option>
                  <option value="pass">Passed</option>
                  <option value="needs_upgrade">Needs an upgrade</option>
                  <option value="mac">Uses a Mac</option>
                  <option value="none">No result yet</option>
                </SelectField>
                <label htmlFor="tp-bsn" className="flex items-center gap-2 self-end pb-2 text-sm">
                  <input id="tp-bsn" name="bsn" type="checkbox" value="1" defaultChecked={filters.bsnRn} className="size-4 accent-primary" />
                  BSN or RN only
                </label>
                <label htmlFor="tp-archived" className="flex items-center gap-2 self-end pb-2 text-sm">
                  <input id="tp-archived" name="archived" type="checkbox" value="1" defaultChecked={filters.archived} className="size-4 accent-primary" />
                  Show archived people
                </label>
              </div>
            </details>
          </form>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {data.total === 1 ? "1 person" : `${data.total} people`}
              {currentFolder ? ` in ${currentFolder.name}` : ""}
            </p>
            <nav aria-label="View" className="flex gap-1">
              <Link href={href(filters, { view: "table" })} aria-current={filters.view === "table" ? "page" : undefined} className={buttonVariants({ variant: filters.view === "table" ? "secondary" : "ghost", size: "sm" })}>
                <Table2 aria-hidden /> Table
              </Link>
              <Link href={href(filters, { view: "cards" })} aria-current={filters.view === "cards" ? "page" : undefined} className={buttonVariants({ variant: filters.view === "cards" ? "secondary" : "ghost", size: "sm" })}>
                <LayoutGrid aria-hidden /> Cards
              </Link>
            </nav>
          </div>

          {data.canManage && data.rows.length > 0 && !filters.archived ? (
            <>
              <form id={BULK_FORM} />
              <PoolBulkBar formId={BULK_FORM} folders={data.folders} clients={clients} shares={shares} />
            </>
          ) : null}

          {data.rows.length === 0 ? (
            <EmptyState
              icon={Users}
              title={filtering || filters.folderId ? "No one matches these filters" : "Add your first applicant"}
              description={filtering || filters.folderId ? "Try fewer filters, another folder or a different spelling." : "People you add appear here, ready to sort into folders and share with clients."}
              action={
                filtering ? (
                  <Link href={BASE} className={buttonVariants({ variant: "outline" })}>
                    Reset filters
                  </Link>
                ) : undefined
              }
            />
          ) : filters.view === "cards" ? (
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Applicants">
              {data.rows.map((r) => (
                <li key={r.id} className="flex flex-col overflow-hidden rounded-xl border bg-card">
                  {r.hasVideo ? (
                    <div className="flex h-24 items-center justify-center gap-2 bg-success-surface text-sm font-medium text-success">
                      <Video aria-hidden className="size-4" /> Video ready
                    </div>
                  ) : (
                    <div className="flex h-24 items-center justify-center bg-muted text-xs text-muted-foreground">No video yet</div>
                  )}
                  <div className="flex flex-1 flex-col gap-2 p-3">
                    <div className="flex items-start justify-between gap-2">
                      <label className="flex min-w-0 items-start gap-2">
                        {data.canManage && !filters.archived ? <input type="checkbox" form={BULK_FORM} name="applicant" value={r.id} aria-label={`Select ${r.fullName}`} className="mt-1 size-4 shrink-0 accent-primary" /> : null}
                        <Link href={profile(r)} className="font-medium text-primary underline-offset-4 hover:underline">
                          {r.fullName}
                        </Link>
                      </label>
                    </div>
                    {r.positions ? <p className="text-sm">{r.positions}</p> : null}
                    {r.location ? <p className="text-xs text-muted-foreground">{r.location}</p> : null}
                    <div className="mt-auto flex flex-wrap gap-1">
                      <PoolStatusBadge status={r.status} />
                      <ConsentBadge state={r.consentState} />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <Table stack>
              <TableHeader>
                <TableRow>
                  <SortHead filters={filters} sort="name">
                    Name
                  </SortHead>
                  {data.canManage && !filters.archived ? (
                    <TableHead className="w-10">
                      <span className="sr-only">Select</span>
                    </TableHead>
                  ) : null}
                  <TableHead>Positions</TableHead>
                  <SortHead filters={filters} sort="status">
                    Status
                  </SortHead>
                  <TableHead>Video</TableHead>
                  <TableHead>System check</TableHead>
                  <SortHead filters={filters} sort="followup">
                    Follow-ups
                  </SortHead>
                  <TableHead>Consent</TableHead>
                  <TableHead>Available</TableHead>
                  <TableHead>Folders</TableHead>
                  <SortHead filters={filters} sort="added">
                    Added
                  </SortHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="min-w-40 font-medium whitespace-normal">
                      <Link href={profile(r)} className="text-primary underline-offset-4 hover:underline">
                        {r.fullName}
                      </Link>
                      {r.email ? <span className="block text-xs font-normal break-all text-muted-foreground">{r.email}</span> : null}
                    </TableCell>
                    {data.canManage && !filters.archived ? (
                      <TableCell label="Select">
                        <input type="checkbox" form={BULK_FORM} name="applicant" value={r.id} aria-label={`Select ${r.fullName}`} className="size-4 accent-primary" />
                      </TableCell>
                    ) : null}
                    <TableCell label="Positions" className="whitespace-normal">
                      {r.positions ?? <span className="text-muted-foreground">-</span>}
                      {r.bsnRn ? <span className="block text-xs text-muted-foreground">BSN or RN</span> : null}
                    </TableCell>
                    <TableCell label="Status">
                      <PoolStatusBadge status={r.status} />
                    </TableCell>
                    <TableCell label="Video">{r.hasVideo ? "Yes" : <span className="text-muted-foreground">No</span>}</TableCell>
                    <TableCell label="System check">{r.scResult ? <OutcomeBadge outcome={r.scResult} /> : <span className="text-muted-foreground">-</span>}</TableCell>
                    <TableCell label="Follow-ups" className="whitespace-nowrap">
                      {r.followUpCount ? (
                        <>
                          {r.followUpCount}
                          <span className="block text-xs text-muted-foreground">Last {formatInZone(r.lastFollowUpAt!, undefined, "MMM d")}</span>
                        </>
                      ) : (
                        <span className="text-muted-foreground">None</span>
                      )}
                    </TableCell>
                    <TableCell label="Consent">
                      <ConsentBadge state={r.consentState} />
                    </TableCell>
                    <TableCell label="Available">
                      <Yes on={r.available} />
                    </TableCell>
                    <TableCell label="Folders" className="whitespace-normal">
                      {r.folderIds.length ? r.folderIds.map((id) => folderName.get(id)).filter(Boolean).join(", ") : <span className="text-muted-foreground">-</span>}
                    </TableCell>
                    <TableCell label="Added" className="whitespace-nowrap">{formatInZone(r.createdAt, undefined, "MMM d, yyyy")}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {data.rows.length > 0 ? <PagerLinks info={data.info} basePath={BASE} query={query} defaultSize={DEFAULT_PAGE_SIZE} label="applicants" /> : null}
        </div>
      </div>
    </PageContainer>
  );
}
