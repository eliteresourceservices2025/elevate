import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { fieldCrypto } from "@/lib/crypto";
import { isUniqueViolation } from "@/lib/db-errors";
import { ActionFailure } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import { todayInZone } from "@/modules/org/service";
import { clients, employees } from "@/modules/people/schema";
import { createClientRecord, type Tx } from "@/modules/people/service";
import { createDraftOpeningFromPipeline } from "@/modules/recruiting/service";
import { OPENING_STATUSES, STATUS_LABELS, type DealStatus } from "./constants";
import { clientDealPlacements, clientDealStatusHistory, clientDeals, clientProspects } from "./schema";
import { formatVaHalves } from "./validators";

// Every write of the client pipeline. Callers (actions.ts, the import, the job) have already authorized. Notes are encrypted with a
// context that names the row; audit rows carry ids, status codes, field names and counts only, never a note, a contact detail or a name.
// The people and recruiting modules are written only through their own service functions (createClientRecord,
// createDraftOpeningFromPipeline): this module never inserts into their tables (boundaries.test.ts).

export type Actor = { id: string; email: string };

export const pipelineToday = () => todayInZone();

export const prospectNotesContext = (id: string) => `client_prospect:notes:${id}`;
export const dealNotesContext = (id: string) => `client_deal:role_notes:${id}`;
export const statusNoteContext = (id: string) => `client_deal_status:note:${id}`;
export const placementNoteContext = (id: string) => `client_deal_placement:note:${id}`;

export const seal = (value: string | null | undefined, context: string): string | null => (value && value.trim() ? fieldCrypto().encrypt(value.trim(), context) : null);

/** Decrypts a note; an unreadable one reads as null (logged by id only), so one bad row never breaks a page. */
export function open(stored: string | null, context: string): string | null {
  if (!stored) return null;
  try {
    return fieldCrypto().decrypt(stored, context);
  } catch (error) {
    console.error("client pipeline note unreadable:", { context: context.split(":").slice(0, 2).join(":"), error: error instanceof Error ? error.name : "UnknownError" });
    return null;
  }
}

function notFuture(day: string, today: string) {
  if (day > today) throw new ActionFailure("The date can't be in the future.");
}

// ---------- Prospects ----------

export type ProspectInput = {
  businessName: string;
  contactName: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  industry: string | null;
  timeZone: string | null;
  /** Halves (1 = 0.5 VA); null when not given. */
  vasNeeded: number | null;
  notes: string | null;
};

const PLAIN_FIELDS = ["businessName", "contactName", "address", "phone", "email", "website", "industry", "timeZone"] as const;

async function lockProspect(tx: Tx, prospectId: string) {
  const [p] = await tx.select().from(clientProspects).where(eq(clientProspects.id, prospectId)).for("update");
  if (!p || p.archivedAt) throw new ActionFailure("That client was not found.");
  return p;
}

async function lockDeal(tx: Tx, dealId: string) {
  const [d] = await tx.select().from(clientDeals).where(eq(clientDeals.id, dealId)).for("update");
  if (!d || d.archivedAt) throw new ActionFailure("That deal was not found.");
  const prospect = await lockProspect(tx, d.prospectId);
  return { deal: d, prospect };
}

const nameTaken = (error: unknown) => {
  if (isUniqueViolation(error)) return new ActionFailure("A client with that business name is already in the pipeline.");
  return error;
};

export async function createProspectIn(tx: Tx, actor: Actor, input: ProspectInput, importBatchId: string | null = null): Promise<string> {
  const id = randomUUID();
  const { notes, vasNeeded, ...plain } = input;
  try {
    await tx.insert(clientProspects).values({ id, ...plain, vasNeededHalves: vasNeeded, notesEnc: seal(notes, prospectNotesContext(id)), importBatchId, createdBy: actor.id, updatedBy: actor.id });
  } catch (error) {
    throw nameTaken(error);
  }
  await writeAudit({ actor, action: "clientpipeline.prospect_create", targetType: "client_prospect", targetId: id, after: { fields: PLAIN_FIELDS.filter((f) => plain[f] !== null), vasNeeded, notes: Boolean(notes), importBatchId } }, tx);
  return id;
}

export async function updateProspectIn(tx: Tx, actor: Actor, prospectId: string, input: ProspectInput): Promise<void> {
  const before = await lockProspect(tx, prospectId);
  const { notes, vasNeeded, ...plain } = input;
  const changed: string[] = PLAIN_FIELDS.filter((f) => (before[f] ?? null) !== plain[f]);
  if ((before.vasNeededHalves ?? null) !== vasNeeded) changed.push("vasNeeded");
  const oldNotes = open(before.notesEnc, prospectNotesContext(prospectId));
  if ((oldNotes ?? null) !== (notes?.trim() || null)) changed.push("notes");
  if (changed.length === 0) return;
  try {
    await tx
      .update(clientProspects)
      .set({ ...plain, vasNeededHalves: vasNeeded, notesEnc: seal(notes, prospectNotesContext(prospectId)), updatedBy: actor.id, updatedAt: new Date() })
      .where(eq(clientProspects.id, prospectId));
  } catch (error) {
    throw nameTaken(error);
  }
  await writeAudit({ actor, action: "clientpipeline.prospect_update", targetType: "client_prospect", targetId: prospectId, after: { changed } }, tx);
}

/** Archives the prospect and every deal under it. Nothing is deleted; history and placements stay. */
export async function archiveProspectIn(tx: Tx, actor: Actor, prospectId: string): Promise<void> {
  await lockProspect(tx, prospectId);
  const now = new Date();
  const deals = await tx
    .update(clientDeals)
    .set({ archivedAt: now, updatedBy: actor.id, updatedAt: now })
    .where(and(eq(clientDeals.prospectId, prospectId), isNull(clientDeals.archivedAt)))
    .returning({ id: clientDeals.id });
  await tx.update(clientProspects).set({ archivedAt: now, updatedBy: actor.id, updatedAt: now }).where(eq(clientProspects.id, prospectId));
  await writeAudit({ actor, action: "clientpipeline.prospect_archive", targetType: "client_prospect", targetId: prospectId, after: { deals: deals.length } }, tx);
}

// ---------- Deals ----------

export type DealInput = { roleTitle: string; roleNotes: string | null; vaHalves: number; expectedStartDate: string | null; nextFollowUpDate: string | null };

export async function createDealIn(
  tx: Tx,
  actor: Actor,
  input: DealInput & { prospectId: string; status: DealStatus; statusOn: string | null; statusNote?: string | null },
  importBatchId: string | null = null,
): Promise<{ dealId: string; historyId: string }> {
  await lockProspect(tx, input.prospectId);
  const today = pipelineToday();
  const statusOn = input.statusOn ?? today;
  notFuture(statusOn, today);
  const id = randomUUID();
  await tx.insert(clientDeals).values({
    id,
    prospectId: input.prospectId,
    roleTitle: input.roleTitle,
    roleNotesEnc: seal(input.roleNotes, dealNotesContext(id)),
    vaHalves: input.vaHalves,
    expectedStartDate: input.expectedStartDate,
    nextFollowUpDate: input.nextFollowUpDate,
    followUpSetBy: input.nextFollowUpDate ? actor.id : null,
    status: input.status,
    statusOn,
    importBatchId,
    createdBy: actor.id,
    updatedBy: actor.id,
  });
  const historyId = randomUUID();
  await tx.insert(clientDealStatusHistory).values({ id: historyId, dealId: id, status: input.status, happenedOn: statusOn, noteEnc: seal(input.statusNote, statusNoteContext(historyId)), recordedBy: actor.id });
  await writeAudit({ actor, action: "clientpipeline.deal_create", targetType: "client_deal", targetId: id, after: { prospectId: input.prospectId, status: input.status, vaHalves: input.vaHalves, importBatchId } }, tx);
  return { dealId: id, historyId };
}

export async function updateDealIn(tx: Tx, actor: Actor, dealId: string, input: DealInput): Promise<void> {
  const { deal } = await lockDeal(tx, dealId);
  const changed: string[] = [];
  if (deal.roleTitle !== input.roleTitle) changed.push("roleTitle");
  if (deal.vaHalves !== input.vaHalves) changed.push("vaCount");
  if (deal.expectedStartDate !== input.expectedStartDate) changed.push("expectedStartDate");
  const followUpChanged = deal.nextFollowUpDate !== input.nextFollowUpDate;
  if (followUpChanged) changed.push("nextFollowUpDate");
  if ((open(deal.roleNotesEnc, dealNotesContext(dealId)) ?? null) !== (input.roleNotes?.trim() || null)) changed.push("roleNotes");
  if (changed.length === 0) return;
  await tx
    .update(clientDeals)
    .set({
      roleTitle: input.roleTitle,
      roleNotesEnc: seal(input.roleNotes, dealNotesContext(dealId)),
      vaHalves: input.vaHalves,
      expectedStartDate: input.expectedStartDate,
      ...(followUpChanged ? { nextFollowUpDate: input.nextFollowUpDate, followUpSetBy: input.nextFollowUpDate ? actor.id : null, followUpNotifiedFor: null } : {}),
      updatedBy: actor.id,
      updatedAt: new Date(),
    })
    .where(eq(clientDeals.id, dealId));
  await writeAudit({ actor, action: "clientpipeline.deal_update", targetType: "client_deal", targetId: dealId, after: { changed } }, tx);
}

/** Only the follow-up date (the quick control on the list and the deal card). The reminder goes to whoever set it. */
export async function setFollowUpIn(tx: Tx, actor: Actor, dealId: string, nextFollowUpDate: string | null): Promise<void> {
  const { deal } = await lockDeal(tx, dealId);
  if (deal.nextFollowUpDate === nextFollowUpDate) return;
  await tx
    .update(clientDeals)
    .set({ nextFollowUpDate, followUpSetBy: nextFollowUpDate ? actor.id : null, followUpNotifiedFor: null, updatedBy: actor.id, updatedAt: new Date() })
    .where(eq(clientDeals.id, dealId));
  await writeAudit({ actor, action: "clientpipeline.follow_up_set", targetType: "client_deal", targetId: dealId, after: { set: nextFollowUpDate !== null } }, tx);
}

export async function archiveDealIn(tx: Tx, actor: Actor, dealId: string): Promise<void> {
  await lockDeal(tx, dealId);
  await tx.update(clientDeals).set({ archivedAt: new Date(), updatedBy: actor.id, updatedAt: new Date() }).where(eq(clientDeals.id, dealId));
  await writeAudit({ actor, action: "clientpipeline.deal_archive", targetType: "client_deal", targetId: dealId }, tx);
}

// ---------- Status, placements and the real client ----------

export type StatusChange = {
  dealId: string;
  status: DealStatus;
  happenedOn: string | null;
  note: string | null;
  employeeIds: string[];
  clientId: string | null;
  createClient: boolean;
  /** Import only: VA names from the sheet, kept as an encrypted placement note (never matched to People). */
  placedNames?: string | null;
};

async function linkClient(tx: Tx, actor: Actor, prospect: typeof clientProspects.$inferSelect, change: { clientId: string | null; createClient: boolean }): Promise<"linked" | "created" | null> {
  if (!change.clientId && !change.createClient) return null;
  if (prospect.clientId) {
    if (change.clientId === prospect.clientId) return null;
    throw new ActionFailure("This client is already linked to a client in People. Change the link on the client's page first.");
  }
  let clientId: string;
  if (change.createClient) {
    if (!prospect.timeZone) throw new ActionFailure("Set the client's time zone first, then create the client.");
    try {
      clientId = await createClientRecord(tx, actor, { name: prospect.businessName, timeZone: prospect.timeZone }, "client_pipeline");
    } catch (error) {
      if (isUniqueViolation(error)) throw new ActionFailure("People already has a client with that name. Choose \"It is already in People\"; if it is not in that list, an archived client holds the name: ask HR to rename that one, or rename this client here.");
      throw error;
    }
  } else {
    const [c] = await tx.select({ id: clients.id }).from(clients).where(and(eq(clients.id, change.clientId as string), isNull(clients.archivedAt)));
    if (!c) throw new ActionFailure("That client was not found in People.");
    clientId = c.id;
  }
  try {
    await tx.update(clientProspects).set({ clientId, updatedBy: actor.id, updatedAt: new Date() }).where(eq(clientProspects.id, prospect.id));
  } catch (error) {
    if (isUniqueViolation(error)) throw new ActionFailure("Another client in the pipeline is already linked to that client.");
    throw error;
  }
  return change.createClient ? "created" : "linked";
}

/** Records a status (any move is allowed, backwards included; the history keeps every step). Placed takes people and the real client. */
export async function changeStatusIn(tx: Tx, actor: Actor, change: StatusChange): Promise<{ historyId: string }> {
  const { deal, prospect } = await lockDeal(tx, change.dealId);
  const today = pipelineToday();
  const happenedOn = change.happenedOn ?? today;
  notFuture(happenedOn, today);
  const placing = change.status === "placed";
  if (!placing && (change.employeeIds.length > 0 || change.placedNames || change.clientId || change.createClient)) throw new ActionFailure("People and the client are chosen only when a deal is placed.");

  let newPeople: string[] = [];
  if (placing) {
    const wanted = [...new Set(change.employeeIds)];
    if (wanted.length > 0) {
      const found = await tx.select({ id: employees.id }).from(employees).where(and(inArray(employees.id, wanted), isNull(employees.archivedAt)));
      if (found.length !== wanted.length) throw new ActionFailure("Someone you chose was not found in People.");
    }
    const active = await tx
      .select({ employeeId: clientDealPlacements.employeeId })
      .from(clientDealPlacements)
      .where(and(eq(clientDealPlacements.dealId, deal.id), isNull(clientDealPlacements.removedAt)));
    const already = new Set(active.map((a) => a.employeeId));
    newPeople = wanted.filter((id) => !already.has(id));
    if (active.length === 0 && wanted.length === 0 && !change.placedNames) throw new ActionFailure("Choose the VA or VAs who were placed.");
  }

  const historyId = randomUUID();
  await tx.insert(clientDealStatusHistory).values({ id: historyId, dealId: deal.id, status: change.status, happenedOn, noteEnc: seal(change.note, statusNoteContext(historyId)), recordedBy: actor.id });

  for (const employeeId of newPeople) {
    await tx.insert(clientDealPlacements).values({ id: randomUUID(), dealId: deal.id, historyId, employeeId, createdBy: actor.id });
  }
  if (placing && change.placedNames?.trim()) {
    const pid = randomUUID();
    await tx.insert(clientDealPlacements).values({ id: pid, dealId: deal.id, historyId, placedNoteEnc: seal(change.placedNames, placementNoteContext(pid)), createdBy: actor.id });
  }
  const client = placing ? await linkClient(tx, actor, prospect, change) : null;

  await writeAudit(
    {
      actor,
      action: "clientpipeline.status_change",
      targetType: "client_deal",
      targetId: deal.id,
      before: { status: deal.status },
      after: { status: change.status, happenedOn, note: Boolean(change.note?.trim()), placements: newPeople.length + (change.placedNames?.trim() ? 1 : 0), client },
    },
    tx,
  );
  return { historyId };
}

export async function removePlacementIn(tx: Tx, actor: Actor, placementId: string): Promise<{ dealId: string }> {
  const [p] = await tx.select().from(clientDealPlacements).where(eq(clientDealPlacements.id, placementId)).for("update");
  if (!p || p.removedAt) throw new ActionFailure("That placement was not found.");
  await lockDeal(tx, p.dealId);
  await tx.update(clientDealPlacements).set({ removedAt: new Date(), removedBy: actor.id }).where(eq(clientDealPlacements.id, placementId));
  await writeAudit({ actor, action: "clientpipeline.placement_remove", targetType: "client_deal", targetId: p.dealId, after: { placementId } }, tx);
  return { dealId: p.dealId };
}

/** Links the prospect to an existing client in People, or removes the link (`clientId` null). Never creates one (that is the Placed step). */
export async function linkClientIn(tx: Tx, actor: Actor, prospectId: string, clientId: string | null): Promise<void> {
  const prospect = await lockProspect(tx, prospectId);
  if (clientId === prospect.clientId) return;
  if (clientId === null) {
    await tx.update(clientProspects).set({ clientId: null, updatedBy: actor.id, updatedAt: new Date() }).where(eq(clientProspects.id, prospectId));
  } else {
    await linkClient(tx, actor, { ...prospect, clientId: null }, { clientId, createClient: false });
  }
  await writeAudit({ actor, action: "clientpipeline.client_link", targetType: "client_prospect", targetId: prospectId, after: { clientId } }, tx);
}

/**
 * A DRAFT recruiting opening for a signed deal. The title is the role only: an opening can later be published on the public careers
 * page, and client names are confidential, so neither the business name nor any note is copied.
 */
export async function createOpeningFromDealIn(tx: Tx, actor: Actor, dealId: string): Promise<string> {
  const { deal, prospect } = await lockDeal(tx, dealId);
  if (!OPENING_STATUSES.includes(deal.status as DealStatus)) throw new ActionFailure(`An opening can be made once the contract is signed (now: ${STATUS_LABELS[deal.status as DealStatus] ?? deal.status}).`);
  if (deal.recruitingOpeningId) throw new ActionFailure("This deal already has a recruiting opening.");
  const vas = formatVaHalves(deal.vaHalves);
  const openingId = await createDraftOpeningFromPipeline(tx, actor, {
    title: deal.roleTitle,
    description: `${vas} ${vas === "1" ? "VA" : "VAs"} needed. Write the public description before publishing.`,
    clientId: prospect.clientId,
    dealId: deal.id,
  });
  await tx.update(clientDeals).set({ recruitingOpeningId: openingId, updatedBy: actor.id, updatedAt: new Date() }).where(eq(clientDeals.id, deal.id));
  await writeAudit({ actor, action: "clientpipeline.opening_create", targetType: "client_deal", targetId: deal.id, after: { openingId } }, tx);
  return openingId;
}
