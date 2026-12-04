import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import type { db } from "@/lib/db";
import { ActionFailure } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import type { PoolStatus } from "./constants";
import { poolApplicants, poolStatusHistory } from "./schema";

// Steps shared by the single and bulk actions (actions.ts). They run inside the caller's transaction and assume the caller has
// already authorized. Not a "use server" file, so these are not public endpoints.

export type Actor = { id: string; email: string };
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const SAME_STATUS = "It already has that status.";
export const NOT_FOUND = "That applicant was not found.";

/** Locks one live (not archived, not erased) applicant, or fails. */
export async function lockApplicant(tx: Tx, applicantId: string) {
  const [a] = await tx
    .select()
    .from(poolApplicants)
    .where(and(eq(poolApplicants.id, applicantId), isNull(poolApplicants.anonymizedAt)))
    .for("update");
  if (!a) throw new ActionFailure(NOT_FOUND);
  return a;
}

export const RESTORE_FIRST = "Restore them first.";

/** Like lockApplicant, for changes that need them in the pool: an archived person must be restored first. */
export async function lockLiveApplicant(tx: Tx, applicantId: string) {
  const a = await lockApplicant(tx, applicantId);
  if (a.archivedAt) throw new ActionFailure(RESTORE_FIRST);
  return a;
}

/** Changes the status and writes the history row and an audit row (status values only). */
export async function changeStatusInTx(tx: Tx, actor: Actor, v: { applicantId: string; to: PoolStatus; note?: string | null }, opts: { audit?: boolean } = {}) {
  const a = await lockApplicant(tx, v.applicantId);
  if (a.archivedAt) throw new ActionFailure(RESTORE_FIRST);
  if (a.status === v.to) throw new ActionFailure(SAME_STATUS);
  await tx.update(poolApplicants).set({ status: v.to, updatedAt: new Date() }).where(eq(poolApplicants.id, a.id));
  await tx.insert(poolStatusHistory).values({ applicantId: a.id, fromStatus: a.status, toStatus: v.to, byUserId: actor.id, note: v.note ?? null });
  if (opts.audit !== false) await writeAudit({ actor, action: "pool.status", targetType: "pool_applicant", targetId: a.id, before: { status: a.status }, after: { status: v.to } }, tx);
}

/** The audit view of a record: which fields are filled, never what they say. */
export function auditShape(v: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) {
    if (k === "status" || k === "source" || k === "bsnRn" || k === "discDone" || k === "available") out[k] = val ?? null;
    else if (k !== "id") out[k] = val === undefined || val === null || val === "" ? "empty" : "set";
  }
  return out;
}
