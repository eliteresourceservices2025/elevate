import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { fieldCrypto } from "@/lib/crypto";
import { db } from "@/lib/db";
import { ActionFailure } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import type { DealStatus } from "../constants";
import { clientDealPlacements, clientDeals, clientPipelineImportBatches, clientProspects } from "../schema";
import { createDealIn, createProspectIn, pipelineToday, placementNoteContext, seal, type Actor } from "../service";
import { checkRow, roleTitleFrom, type SheetRow } from "./parse";

// The one-time import of the executives' client spreadsheet. Staged rows are one encrypted payload (context
// "client_pipeline_import:<batch id>"), wiped on apply, on discard and after 14 days; audit rows carry counts only. Applying is one
// transaction: a row that no longer fits throws and nothing is kept. Undo archives what the batch added (nothing is deleted).

const context = (batchId: string) => `client_pipeline_import:${batchId}`;

export async function stagePipelineSheet(actor: Actor, input: { fileName: string; sha256: string; rows: SheetRow[] }): Promise<string> {
  const id = randomUUID();
  const flagged = input.rows.filter((r) => r.flags.length > 0).length;
  await db.transaction(async (tx) => {
    await tx.insert(clientPipelineImportBatches).values({ id, fileName: input.fileName.slice(0, 200), sourceSha256: input.sha256, rowCount: input.rows.length, flaggedCount: flagged, payloadEnc: fieldCrypto().encrypt(JSON.stringify(input.rows), context(id)), createdBy: actor.id });
    await writeAudit({ actor, action: "clientpipeline.import_stage", targetType: "client_pipeline_import_batch", targetId: id, after: { rows: input.rows.length, flagged } }, tx);
  });
  return id;
}

export type ImportPreview = {
  batch: { id: string; fileName: string; createdAt: Date; status: string; result: Record<string, number> | null };
  rows: (SheetRow & { existing: boolean })[];
};

/** The staged rows, with which client names are already in the pipeline (their rows add deals to that client). Caller authorizes. */
export async function loadImportPreview(batchId: string): Promise<ImportPreview | null> {
  const [b] = await db.select().from(clientPipelineImportBatches).where(eq(clientPipelineImportBatches.id, batchId));
  if (!b) return null;
  const rows: SheetRow[] = b.payloadEnc && b.status === "preview" ? (JSON.parse(fieldCrypto().decrypt(b.payloadEnc, context(b.id))) as SheetRow[]) : [];
  const names = await db.select({ name: sql<string>`lower(${clientProspects.businessName})` }).from(clientProspects).where(isNull(clientProspects.archivedAt));
  const existing = new Set(names.map((n) => n.name));
  return {
    batch: { id: b.id, fileName: b.fileName, createdAt: b.createdAt, status: b.status, result: b.result ?? null },
    rows: rows.map((r) => ({ ...r, existing: existing.has(r.businessName.toLowerCase()) })),
  };
}

export type RowFix = { line: number; exclude: boolean; vaCount?: string; status?: DealStatus; startDate?: string };

/** The staged rows with HR's fixes applied and checked again. */
export function applyFixes(rows: SheetRow[], fixes: RowFix[]): { rows: SheetRow[]; excluded: number } {
  const byLine = new Map(fixes.map((f) => [f.line, f]));
  let excluded = 0;
  const out: SheetRow[] = [];
  for (const r of rows) {
    const f = byLine.get(r.line);
    if (f?.exclude) {
      excluded += 1;
      continue;
    }
    const checked = checkRow({
      line: r.line,
      businessName: r.businessName,
      vaRaw: f?.vaCount ?? r.vaRaw,
      statusRaw: r.statusRaw,
      startRaw: f?.startDate ?? r.startRaw,
      vaNames: r.vaNames,
      notes: r.notes,
    });
    // A status chosen in the preview replaces the sheet's word (and its flag).
    out.push(f?.status ? { ...checked, status: f.status, flags: checked.flags.filter((x) => x.kind !== "status") } : checked);
  }
  return { rows: out, excluded };
}

export async function applyPipelineImportIn(actor: Actor, batchId: string, fixes: RowFix[]): Promise<Record<string, number>> {
  return db.transaction(async (tx) => {
    const [b] = await tx.select().from(clientPipelineImportBatches).where(eq(clientPipelineImportBatches.id, batchId)).for("update");
    if (!b || b.status !== "preview" || !b.payloadEnc) throw new ActionFailure("This preview was already used or removed. Upload the file again.");
    const staged = JSON.parse(fieldCrypto().decrypt(b.payloadEnc, context(b.id))) as SheetRow[];
    const { rows, excluded } = applyFixes(staged, fixes);
    const stillFlagged = rows.filter((r) => r.flags.length > 0);
    if (stillFlagged.length > 0) throw new ActionFailure(`Fix or leave out row ${stillFlagged[0].line} first: ${stillFlagged[0].flags[0].message}.`);
    if (rows.length === 0) throw new ActionFailure("Every row is left out. Nothing to import.");

    const today = pipelineToday();
    const prospectIds = new Map<string, string>();
    let prospectsCreated = 0;
    let dealsCreated = 0;
    let placements = 0;
    for (const r of rows) {
      const key = r.businessName.toLowerCase();
      let prospectId = prospectIds.get(key);
      if (!prospectId) {
        const [found] = await tx
          .select({ id: clientProspects.id })
          .from(clientProspects)
          .where(and(sql`lower(${clientProspects.businessName}) = ${key}`, isNull(clientProspects.archivedAt)));
        if (found) prospectId = found.id;
        else {
          prospectId = await createProspectIn(tx, actor, { businessName: r.businessName, contactName: null, address: null, phone: null, email: null, website: null, industry: null, timeZone: null, vasNeeded: null, notes: null }, batchId);
          prospectsCreated += 1;
        }
        prospectIds.set(key, prospectId);
      }
      const status = r.status as DealStatus;
      // The sheet has no status dates: a placed deal is dated by its start date when that has passed, everything else today.
      const statusOn = status === "placed" && r.startDate && r.startDate <= today ? r.startDate : today;
      const nonPlacedNames = status !== "placed" && r.vaNames ? `VA hired column: ${r.vaNames}` : null;
      const made = await createDealIn(
        tx,
        actor,
        { prospectId, roleTitle: roleTitleFrom(r.notes), roleNotes: r.notes || null, vaHalves: r.vaHalves as number, expectedStartDate: r.startDate, nextFollowUpDate: null, status, statusOn, statusNote: [nonPlacedNames, `Imported from ${b.fileName}, row ${r.line}.`].filter(Boolean).join("\n") },
        batchId,
      );
      dealsCreated += 1;
      if (status === "placed" && r.vaNames) {
        const pid = randomUUID();
        await tx.insert(clientDealPlacements).values({ id: pid, dealId: made.dealId, historyId: made.historyId, placedNoteEnc: seal(r.vaNames, placementNoteContext(pid)), createdBy: actor.id });
        placements += 1;
      }
    }
    const result = { rows: rows.length, excluded, prospectsCreated, dealsCreated, placements };
    await tx.update(clientPipelineImportBatches).set({ status: "applied", payloadEnc: null, appliedAt: new Date(), appliedBy: actor.id, result }).where(eq(clientPipelineImportBatches.id, batchId));
    await writeAudit({ actor, action: "clientpipeline.import_apply", targetType: "client_pipeline_import_batch", targetId: batchId, after: result }, tx);
    return result;
  });
}

export async function discardPipelineImportIn(actor: Actor, batchId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [b] = await tx.select().from(clientPipelineImportBatches).where(eq(clientPipelineImportBatches.id, batchId)).for("update");
    if (!b || b.status !== "preview") throw new ActionFailure("This preview was already used or removed.");
    await tx.update(clientPipelineImportBatches).set({ status: "discarded", payloadEnc: null, discardedAt: new Date() }).where(eq(clientPipelineImportBatches.id, batchId));
    await writeAudit({ actor, action: "clientpipeline.import_discard", targetType: "client_pipeline_import_batch", targetId: batchId }, tx);
  });
}

/** Archives every deal the batch added, and every client it created that has no other live deal. Nothing is deleted. */
export async function undoPipelineImportIn(actor: Actor, batchId: string): Promise<{ deals: number; prospects: number }> {
  return db.transaction(async (tx) => {
    const [b] = await tx.select().from(clientPipelineImportBatches).where(eq(clientPipelineImportBatches.id, batchId)).for("update");
    if (!b || b.status !== "applied") throw new ActionFailure("Only an applied import can be undone.");
    const now = new Date();
    const deals = await tx
      .update(clientDeals)
      .set({ archivedAt: now, updatedBy: actor.id, updatedAt: now })
      .where(and(eq(clientDeals.importBatchId, batchId), isNull(clientDeals.archivedAt)))
      .returning({ id: clientDeals.id });
    const prospects = await tx
      .update(clientProspects)
      .set({ archivedAt: now, updatedBy: actor.id, updatedAt: now })
      .where(
        and(
          eq(clientProspects.importBatchId, batchId),
          isNull(clientProspects.archivedAt),
          sql`not exists (select 1 from ops.client_deals d where d.prospect_id = ${clientProspects.id} and d.archived_at is null)`,
        ),
      )
      .returning({ id: clientProspects.id });
    await tx.update(clientPipelineImportBatches).set({ status: "undone" }).where(eq(clientPipelineImportBatches.id, batchId));
    await writeAudit({ actor, action: "clientpipeline.import_undo", targetType: "client_pipeline_import_batch", targetId: batchId, after: { deals: deals.length, prospects: prospects.length } }, tx);
    return { deals: deals.length, prospects: prospects.length };
  });
}

/** Recent uploads for the import page (counts only). */
export async function recentImports() {
  return db
    .select({ id: clientPipelineImportBatches.id, fileName: clientPipelineImportBatches.fileName, status: clientPipelineImportBatches.status, rowCount: clientPipelineImportBatches.rowCount, flaggedCount: clientPipelineImportBatches.flaggedCount, createdAt: clientPipelineImportBatches.createdAt, result: clientPipelineImportBatches.result })
    .from(clientPipelineImportBatches)
    .orderBy(sql`${clientPipelineImportBatches.createdAt} desc`)
    .limit(10);
}
