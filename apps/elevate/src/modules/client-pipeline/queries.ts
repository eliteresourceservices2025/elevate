import "server-only";
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { authorize, can } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { pageInfo, type PageInfo } from "@/lib/pagination";
import { clients, employees } from "@/modules/people/schema";
import { displayName } from "@/modules/people/format";
import { BOARD_CLOSED_DAYS, CLOSED_STATUSES, DEAL_STATUSES, OPENING_STATUSES, STUCK_DAYS, type DealStatus } from "./constants";
import { likePattern, type PipelineFilters } from "./filters";
import { followUpReason, type FollowUpReason } from "./follow-up";
import { clientDealPlacements, clientDealStatusHistory, clientDeals, clientProspects } from "./schema";
import { dealNotesContext, open, pipelineToday, placementNoteContext, prospectNotesContext, statusNoteContext } from "./service";
import { formatVaHalves } from "./validators";

// Reads for the client pipeline pages. Each starts with requireUser() and authorize("clientpipeline.view"); notes are decrypted
// only after that. Executive, HR Admin and Super Admin hold the same reach (all), so there is nothing to scope per row.

const OPEN = sql`${clientDeals.status} not in ('placed','no_longer_interested')`;
const LIVE = and(isNull(clientDeals.archivedAt), isNull(clientProspects.archivedAt));
const daysAgo = (today: string, days: number) => new Date(Date.parse(`${today}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

/** Deals that need a follow-up today, in SQL (the same rule as followUpReason). */
const needsFollowUpSql = (today: string) =>
  sql`(${OPEN} and ((${clientDeals.nextFollowUpDate} is not null and ${clientDeals.nextFollowUpDate} <= ${today}) or (${clientDeals.nextFollowUpDate} is null and ${clientDeals.status} = 'waiting_for_contract' and ${clientDeals.statusOn} < ${daysAgo(today, STUCK_DAYS)})))`;

const STATUS_ORDER = sql.raw(`array_position(array[${DEAL_STATUSES.map((s) => `'${s}'`).join(",")}]::text[], ops.client_deals.status)`);

export type DealRow = {
  dealId: string;
  prospectId: string;
  businessName: string;
  industry: string | null;
  roleTitle: string;
  vas: string;
  placedCount: number;
  status: DealStatus;
  statusOn: string;
  /** The note of the newest status row, only for "Waiting for contract" (shown on hover). */
  waitingNote: string | null;
  placedNames: string[];
  nextFollowUpDate: string | null;
  followUp: FollowUpReason;
  expectedStartDate: string | null;
  hasClient: boolean;
  hasTimeZone: boolean;
};

type RawDeal = typeof clientDeals.$inferSelect & { businessName: string; industry: string | null; clientId: string | null; timeZone: string | null };

/** People placed on each deal (names of people from People; sheet names stay hidden behind a count of "from the sheet"). */
async function placementsFor(dealIds: string[]) {
  const out = new Map<string, { id: string; employeeId: string | null; name: string | null; note: string | null; createdAt: Date }[]>();
  if (dealIds.length === 0) return out;
  const rows = await db
    .select({ id: clientDealPlacements.id, dealId: clientDealPlacements.dealId, employeeId: clientDealPlacements.employeeId, noteEnc: clientDealPlacements.placedNoteEnc, createdAt: clientDealPlacements.createdAt, first: employees.legalFirstName, last: employees.legalLastName, preferred: employees.preferredName })
    .from(clientDealPlacements)
    .leftJoin(employees, eq(employees.id, clientDealPlacements.employeeId))
    .where(and(inArray(clientDealPlacements.dealId, dealIds), isNull(clientDealPlacements.removedAt)))
    .orderBy(asc(clientDealPlacements.createdAt));
  for (const r of rows) {
    const list = out.get(r.dealId) ?? [];
    list.push({ id: r.id, employeeId: r.employeeId, name: r.first && r.last ? displayName({ legalFirstName: r.first, legalLastName: r.last, preferredName: r.preferred }) : null, note: r.noteEnc ? open(r.noteEnc, placementNoteContext(r.id)) : null, createdAt: r.createdAt });
    out.set(r.dealId, list);
  }
  return out;
}

/** The note of the newest status row of each "Waiting for contract" deal. */
async function waitingNotes(deals: RawDeal[]) {
  const ids = deals.filter((d) => d.status === "waiting_for_contract").map((d) => d.id);
  const out = new Map<string, string | null>();
  if (ids.length === 0) return out;
  const rows = await db
    .selectDistinctOn([clientDealStatusHistory.dealId], { id: clientDealStatusHistory.id, dealId: clientDealStatusHistory.dealId, noteEnc: clientDealStatusHistory.noteEnc })
    .from(clientDealStatusHistory)
    .where(inArray(clientDealStatusHistory.dealId, ids))
    .orderBy(clientDealStatusHistory.dealId, desc(clientDealStatusHistory.createdAt));
  for (const r of rows) out.set(r.dealId, open(r.noteEnc, statusNoteContext(r.id)));
  return out;
}

async function toRows(deals: RawDeal[], today: string): Promise<DealRow[]> {
  const placements = await placementsFor(deals.map((d) => d.id));
  const notes = await waitingNotes(deals);
  return deals.map((d) => {
    const placed = placements.get(d.id) ?? [];
    return {
      dealId: d.id,
      prospectId: d.prospectId,
      businessName: d.businessName,
      industry: d.industry,
      roleTitle: d.roleTitle,
      vas: formatVaHalves(d.vaHalves),
      placedCount: placed.filter((p) => p.employeeId).length,
      status: d.status as DealStatus,
      statusOn: d.statusOn,
      waitingNote: notes.get(d.id) ?? null,
      placedNames: placed.map((p) => p.name ?? p.note ?? "").filter(Boolean),
      nextFollowUpDate: d.nextFollowUpDate,
      followUp: followUpReason({ status: d.status as DealStatus, statusOn: d.statusOn, nextFollowUpDate: d.nextFollowUpDate }, today),
      expectedStartDate: d.expectedStartDate,
      hasClient: d.clientId !== null,
      hasTimeZone: d.timeZone !== null,
    };
  });
}

function whereFor(f: PipelineFilters, today: string): SQL | undefined {
  const pattern = likePattern(f.q);
  return and(
    LIVE,
    f.status === "open" ? OPEN : f.status === "all" ? undefined : eq(clientDeals.status, f.status),
    f.industry ? sql`lower(${clientProspects.industry}) = lower(${f.industry})` : undefined,
    f.followUpOnly ? needsFollowUpSql(today) : undefined,
    f.q ? or(ilike(clientProspects.businessName, pattern), ilike(clientProspects.contactName, pattern), ilike(clientDeals.roleTitle, pattern), ilike(clientProspects.industry, pattern)) : undefined,
  );
}

function selectDeals() {
  return db
    .select({
      id: clientDeals.id,
      prospectId: clientDeals.prospectId,
      roleTitle: clientDeals.roleTitle,
      roleNotesEnc: clientDeals.roleNotesEnc,
      vaHalves: clientDeals.vaHalves,
      expectedStartDate: clientDeals.expectedStartDate,
      nextFollowUpDate: clientDeals.nextFollowUpDate,
      followUpSetBy: clientDeals.followUpSetBy,
      followUpNotifiedFor: clientDeals.followUpNotifiedFor,
      stuckNotifiedAt: clientDeals.stuckNotifiedAt,
      recruitingOpeningId: clientDeals.recruitingOpeningId,
      status: clientDeals.status,
      statusOn: clientDeals.statusOn,
      statusAt: clientDeals.statusAt,
      importBatchId: clientDeals.importBatchId,
      createdBy: clientDeals.createdBy,
      updatedBy: clientDeals.updatedBy,
      archivedAt: clientDeals.archivedAt,
      createdAt: clientDeals.createdAt,
      updatedAt: clientDeals.updatedAt,
      businessName: clientProspects.businessName,
      industry: clientProspects.industry,
      clientId: clientProspects.clientId,
      timeZone: clientProspects.timeZone,
    })
    .from(clientDeals)
    .innerJoin(clientProspects, eq(clientProspects.id, clientDeals.prospectId));
}

export type PipelineSummary = { activeDeals: number; vasNeeded: string; vasPlaced90: number; needFollowUp: number };

async function summary(today: string): Promise<PipelineSummary> {
  const [s] = await db
    .select({
      active: sql<number>`count(*) filter (where ${OPEN})::int`,
      halves: sql<number>`coalesce(sum(${clientDeals.vaHalves}) filter (where ${OPEN}), 0)::int`,
      follow: sql<number>`count(*) filter (where ${needsFollowUpSql(today)})::int`,
    })
    .from(clientDeals)
    .innerJoin(clientProspects, eq(clientProspects.id, clientDeals.prospectId))
    .where(LIVE);
  const [p] = await db
    .select({ n: count() })
    .from(clientDealPlacements)
    .innerJoin(clientDeals, eq(clientDeals.id, clientDealPlacements.dealId))
    .innerJoin(clientProspects, eq(clientProspects.id, clientDeals.prospectId))
    .where(and(LIVE, isNull(clientDealPlacements.removedAt), sql`${clientDealPlacements.employeeId} is not null`, sql`${clientDealPlacements.createdAt} >= now() - interval '90 days'`));
  return { activeDeals: s?.active ?? 0, vasNeeded: formatVaHalves(s?.halves ?? 0), vasPlaced90: p?.n ?? 0, needFollowUp: s?.follow ?? 0 };
}

async function industries(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ industry: clientProspects.industry })
    .from(clientProspects)
    .where(and(isNull(clientProspects.archivedAt), sql`${clientProspects.industry} is not null`))
    .orderBy(asc(clientProspects.industry))
    .limit(200);
  return rows.map((r) => r.industry as string);
}

/** The list page: the summary cards, one page of deals (table view) or the board's deals, and the filter choices. */
export async function getPipeline(f: PipelineFilters, paging: { page: number; pageSize: number }) {
  const actor = await requireUser();
  await authorize(actor, "clientpipeline.view");
  const today = pipelineToday();
  const where = whereFor(f, today);

  let rows: DealRow[];
  let info: PageInfo;
  if (f.view === "board") {
    // Every open deal, plus closed ones from the last 90 days (older closed deals are on the table with Status: all).
    const boardWhere = and(whereFor({ ...f, status: f.status === "open" ? "all" : f.status }, today), or(OPEN, sql`${clientDeals.statusOn} >= ${daysAgo(today, BOARD_CLOSED_DAYS)}`));
    const raw = await selectDeals().where(boardWhere).orderBy(desc(clientDeals.statusAt)).limit(500);
    rows = await toRows(raw, today);
    info = pageInfo(rows.length, 1, Math.max(rows.length, 1));
  } else {
    const [{ total }] = await db.select({ total: count() }).from(clientDeals).innerJoin(clientProspects, eq(clientProspects.id, clientDeals.prospectId)).where(where);
    info = pageInfo(total, paging.page, paging.pageSize);
    const order =
      f.sort === "name"
        ? [asc(sql`lower(${clientProspects.businessName})`), asc(clientDeals.createdAt)]
        : f.sort === "follow_up"
          ? [sql`${clientDeals.nextFollowUpDate} asc nulls last`, desc(clientDeals.statusAt)]
          : f.sort === "status"
            ? [asc(STATUS_ORDER), desc(clientDeals.statusAt)]
            : [desc(clientDeals.updatedAt), desc(clientDeals.id)];
    const raw = await selectDeals()
      .where(where)
      .orderBy(...order)
      .limit(info.pageSize)
      .offset(info.offset);
    rows = await toRows(raw, today);
  }
  return { rows, info, today, summary: await summary(today), industries: await industries() };
}

export type TimelineEntry = { id: string; status: DealStatus; happenedOn: string; note: string | null; recordedBy: string; createdAt: Date };
export type PlacementView = { id: string; employeeId: string | null; name: string | null; note: string | null };
export type DealView = DealRow & { roleNotes: string | null; timeline: TimelineEntry[]; placements: PlacementView[]; opening: { id: string; title: string; status: string } | null; canMakeOpening: boolean };

/** Who recorded a status: their name in People when they have one, else their sign-in email. */
async function recorderNames(userIds: string[]) {
  const out = new Map<string, string>();
  if (userIds.length === 0) return out;
  const rows = (await db.execute(sql`
    select u.id, u.email, e.legal_first_name as first, e.legal_last_name as last, e.preferred_name as preferred
    from core.users u left join core.employees e on e.user_id = u.id
    where u.id in (${sql.join(userIds.map((id) => sql`${id}::uuid`), sql`, `)})`)) as unknown as { id: string; email: string; first: string | null; last: string | null; preferred: string | null }[];
  for (const r of rows) out.set(r.id, r.first && r.last ? displayName({ legalFirstName: r.first, legalLastName: r.last, preferredName: r.preferred }) : r.email);
  return out;
}

/** One client's page: contact card, notes, every live deal with its timeline, placements and recruiting opening. */
export async function getProspect(prospectId: string) {
  const actor = await requireUser();
  await authorize(actor, "clientpipeline.view");
  const [p] = await db.select().from(clientProspects).where(and(eq(clientProspects.id, prospectId), isNull(clientProspects.archivedAt)));
  if (!p) return null;
  const today = pipelineToday();
  const raw = await selectDeals()
    .where(and(eq(clientDeals.prospectId, prospectId), isNull(clientDeals.archivedAt)))
    .orderBy(asc(clientDeals.createdAt));
  const rows = await toRows(raw, today);
  const dealIds = raw.map((d) => d.id);

  const history = dealIds.length
    ? await db.select().from(clientDealStatusHistory).where(inArray(clientDealStatusHistory.dealId, dealIds)).orderBy(desc(clientDealStatusHistory.createdAt))
    : [];
  const names = await recorderNames([...new Set(history.map((h) => h.recordedBy))]);
  const placements = await placementsFor(dealIds);
  const openingIds = raw.map((d) => d.recruitingOpeningId).filter((x): x is string => Boolean(x));
  const openings = new Map<string, { id: string; title: string; status: string }>();
  if (openingIds.length) {
    const rowsO = (await db.execute(sql`select id, title, status from talent.job_openings where id in (${sql.join(openingIds.map((id) => sql`${id}::uuid`), sql`, `)})`)) as unknown as { id: string; title: string; status: string }[];
    for (const o of rowsO) openings.set(o.id, o);
  }
  let client: { id: string; name: string } | null = null;
  if (p.clientId) {
    const [c] = await db.select({ id: clients.id, name: clients.name }).from(clients).where(eq(clients.id, p.clientId));
    client = c ?? null;
  }

  const deals: DealView[] = rows.map((r) => {
    const d = raw.find((x) => x.id === r.dealId) as RawDeal;
    return {
      ...r,
      roleNotes: open(d.roleNotesEnc, dealNotesContext(d.id)),
      timeline: history
        .filter((h) => h.dealId === d.id)
        .map((h) => ({ id: h.id, status: h.status as DealStatus, happenedOn: h.happenedOn, note: open(h.noteEnc, statusNoteContext(h.id)), recordedBy: names.get(h.recordedBy) ?? "Someone", createdAt: h.createdAt })),
      placements: (placements.get(d.id) ?? []).map((x) => ({ id: x.id, employeeId: x.employeeId, name: x.name, note: x.note })),
      opening: d.recruitingOpeningId ? (openings.get(d.recruitingOpeningId) ?? null) : null,
      canMakeOpening: !d.recruitingOpeningId && OPENING_STATUSES.includes(d.status as DealStatus),
    };
  });

  return {
    prospect: {
      id: p.id,
      businessName: p.businessName,
      contactName: p.contactName,
      address: p.address,
      phone: p.phone,
      email: p.email,
      website: p.website,
      industry: p.industry,
      timeZone: p.timeZone,
      notes: open(p.notesEnc, prospectNotesContext(p.id)),
      /** Typed on the client by the executives (null when not given). */
      vasNeeded: p.vasNeededHalves === null ? null : formatVaHalves(p.vasNeededHalves),
      /** The sum of the open deals' counts, shown beside the typed number. */
      vasOnOpenDeals: formatVaHalves(raw.filter((d) => !CLOSED_STATUSES.includes(d.status as DealStatus)).reduce((n, d) => n + d.vaHalves, 0)),
      client,
    },
    deals,
    today,
  };
}

export type PickOption = { id: string; label: string; detail?: string };

/** Choices for the forms: active people (for Placed) and live clients in People (to link). Names only. */
export async function getPipelineOptions(): Promise<{ people: PickOption[]; clients: PickOption[]; canOpenRecruiting: boolean; canOpenPeople: boolean; canAssignClients: boolean }> {
  const actor = await requireUser();
  await authorize(actor, "clientpipeline.edit");
  const people = await db
    .select({ id: employees.id, first: employees.legalFirstName, last: employees.legalLastName, preferred: employees.preferredName, email: employees.workEmail })
    .from(employees)
    .where(and(isNull(employees.archivedAt), sql`${employees.status} <> 'separated'`))
    .orderBy(asc(employees.legalLastName), asc(employees.legalFirstName))
    .limit(2000);
  const clientRows = await db.select({ id: clients.id, name: clients.name }).from(clients).where(isNull(clients.archivedAt)).orderBy(asc(clients.name)).limit(1000);
  return {
    people: people.map((e) => ({ id: e.id, label: displayName({ legalFirstName: e.first, legalLastName: e.last, preferredName: e.preferred }), detail: e.email ?? undefined })),
    clients: clientRows.map((c) => ({ id: c.id, label: c.name })),
    // Executives may create a draft opening here but cannot open Recruiting: the deal card shows the opening as text for them.
    canOpenRecruiting: can(actor, "recruiting.manage_openings"),
    // Executives don't open profiles or assign clients: placed VAs show as names for them, and HR gets the Employment tab link.
    canOpenPeople: can(actor, "people.view_profile"),
    canAssignClients: can(actor, "people.manage_assignments"),
  };
}
