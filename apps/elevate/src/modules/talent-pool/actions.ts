"use server";

import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { isUniqueViolation } from "@/lib/db-errors";
import { ActionFailure, fail, runAction, type ActionResult } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import { POOL_MONTHS, addMonthsUtc } from "@/modules/recruiting/constants";
import { candidateForPool } from "@/modules/recruiting/service";
import { MAX_FOLDERS, consentDateProblem } from "./constants";
import { eraseFilesInTx, removeStoredFiles } from "./files";
import { eraseInterviewTextInTx } from "./interviews";
import { eraseShareDataInTx } from "./shares";
import { poolApplicants, poolFolderMembers, poolFolders, poolStatusHistory } from "./schema";
import { NOT_FOUND, auditShape, changeStatusInTx, lockApplicant, lockLiveApplicant } from "./service";
import { applicantIdSchema, applicantSchema, applicationIdSchema, bulkStatusSchema, consentSchema, eraseSchema, folderIdSchema, folderMembersSchema, folderSchema, statusSchema } from "./validators";

// The applicant pool (docs/modules/talent-pool.md). Every export here is a public endpoint: requireUser() first, then authorize().
// Audit rows carry ids, status values and which fields are filled, never names, contact details or notes.

const first = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? "Check the form and try again.";
const DUPLICATE_EMAIL = "Someone with this email is already in the pool.";
const refresh = (applicantId?: string) => {
  revalidatePath("/talent-pool");
  if (applicantId) revalidatePath(`/talent-pool/${applicantId}`);
};

// ---- People ---------------------------------------------------------------------------------------------------------------

export async function saveApplicant(input: unknown): Promise<ActionResult<{ id: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.manage");
    const parsed = applicantSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { id: editId, status, loadedAt, availabilityAsked, ...v } = parsed.data;
    const fields = {
      fullName: v.fullName,
      email: v.email ?? null,
      phone: v.phone ?? null,
      location: v.location ?? null,
      positions: v.positions ?? null,
      source: v.source ?? null,
      sourceDetail: v.sourceDetail ?? null,
      bsnRn: v.bsnRn,
      discDone: v.discDone,
      offerNote: v.offerNote ?? null,
      available: v.available,
      notes: v.notes ?? null,
    };
    try {
      const id = await db.transaction(async (tx) => {
        if (editId) {
          const before = await lockLiveApplicant(tx, editId);
          if (loadedAt && before.updatedAt.getTime() !== new Date(loadedAt).getTime()) throw new ActionFailure("Someone changed this record. Reload and try again.");
          // The checked date moves when the answer changes, or when HR says they asked again and got the same answer.
          const availabilityChecked = before.available !== fields.available || (availabilityAsked && fields.available !== null);
          await tx
            .update(poolApplicants)
            .set({ ...fields, ...(availabilityChecked ? { availabilityCheckedAt: fields.available === null ? null : new Date() } : {}), updatedAt: new Date() })
            .where(eq(poolApplicants.id, editId));
          await writeAudit({ actor, action: "pool.update", targetType: "pool_applicant", targetId: editId, after: auditShape(fields) }, tx);
          return editId;
        }
        const start = status ?? "pending_vr";
        const [created] = await tx
          .insert(poolApplicants)
          .values({ ...fields, status: start, availabilityCheckedAt: fields.available === null ? null : new Date(), createdBy: actor.id })
          .returning({ id: poolApplicants.id });
        await writeAudit({ actor, action: "pool.create", targetType: "pool_applicant", targetId: created.id, after: auditShape({ ...fields, status: start }) }, tx);
        return created.id;
      });
      refresh(id);
      return { ok: true, data: { id } };
    } catch (error) {
      if (isUniqueViolation(error)) return fail(DUPLICATE_EMAIL);
      throw error;
    }
  });
}

export async function setApplicantStatus(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.manage");
    const parsed = statusSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const v = parsed.data;
    await db.transaction((tx) => changeStatusInTx(tx, actor, { applicantId: v.applicantId, to: v.status, note: v.note ?? null }));
    refresh(v.applicantId);
    return { ok: true, data: undefined };
  });
}

/** One status for many people. Each person is changed (and audited) in their own transaction; one that already has the status is skipped. A summary row follows. */
export async function bulkSetStatus(input: unknown): Promise<ActionResult<{ changed: number }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.manage");
    const parsed = bulkStatusSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { applicantIds, status } = parsed.data;
    let changed = 0;
    for (const applicantId of new Set(applicantIds)) {
      try {
        await db.transaction((tx) => changeStatusInTx(tx, actor, { applicantId, to: status }));
        changed++;
      } catch (error) {
        if (!(error instanceof ActionFailure)) throw error;
      }
    }
    await writeAudit({ actor, action: "pool.bulk_status", targetType: "pool_applicant", metadata: { status, count: changed, asked: applicantIds.length } });
    refresh();
    return { ok: true, data: { changed } };
  });
}

// ---- Consent --------------------------------------------------------------------------------------------------------------

export async function recordConsent(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.manage");
    const parsed = consentSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const v = parsed.data;
    const problem = consentDateProblem(v.at);
    if (problem) return fail(problem);
    // Midday UTC keeps the day the same in Arizona and Manila.
    const at = new Date(`${v.at}T12:00:00Z`);
    await db.transaction(async (tx) => {
      const a = await lockLiveApplicant(tx, v.applicantId);
      await tx
        .update(poolApplicants)
        .set({ consentAt: at, consentBy: actor.id, consentMethod: v.method, consentExpiresAt: addMonthsUtc(at, POOL_MONTHS), updatedAt: new Date() })
        .where(eq(poolApplicants.id, a.id));
      await writeAudit({ actor, action: "pool.consent", targetType: "pool_applicant", targetId: a.id, after: { method: v.method, at: v.at } }, tx);
    });
    refresh(v.applicantId);
    return { ok: true, data: undefined };
  });
}

export async function withdrawConsent(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.manage");
    const parsed = applicantIdSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { applicantId } = parsed.data;
    await db.transaction(async (tx) => {
      const a = await lockLiveApplicant(tx, applicantId);
      if (!a.consentAt) throw new ActionFailure("There is no consent to withdraw.");
      await tx.update(poolApplicants).set({ consentAt: null, consentBy: null, consentMethod: null, consentExpiresAt: null, updatedAt: new Date() }).where(eq(poolApplicants.id, a.id));
      await writeAudit({ actor, action: "pool.consent_withdrawn", targetType: "pool_applicant", targetId: a.id }, tx);
    });
    refresh(applicantId);
    return { ok: true, data: undefined };
  });
}

// ---- Archive and erase ----------------------------------------------------------------------------------------------------

async function setArchived(actor: Awaited<ReturnType<typeof requireUser>>, input: unknown, archived: boolean): Promise<ActionResult> {
  return runAction(async () => {
    await authorize(actor, "pool.manage");
    const parsed = applicantIdSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { applicantId } = parsed.data;
    try {
      await db.transaction(async (tx) => {
        const a = await lockApplicant(tx, applicantId);
        if ((a.archivedAt !== null) === archived) throw new ActionFailure(archived ? "They are already archived." : "They are not archived.");
        await tx.update(poolApplicants).set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() }).where(eq(poolApplicants.id, a.id));
        await writeAudit({ actor, action: archived ? "pool.archive" : "pool.restore", targetType: "pool_applicant", targetId: a.id }, tx);
      });
    } catch (error) {
      // Restoring someone whose email now belongs to another live record.
      if (isUniqueViolation(error)) return fail(DUPLICATE_EMAIL);
      throw error;
    }
    refresh(applicantId);
    return { ok: true, data: undefined };
  });
}

/**
 * Copy a careers applicant into the pool. If they are already there (same careers record or same email), their pool id is
 * returned and nothing changes. A "keep my details" tick on the careers form is copied as consent, unless it has run out.
 */
export async function addFromApplication(input: unknown): Promise<ActionResult<{ id: string; created: boolean }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.manage");
    await authorize(actor, "recruiting.view");
    const parsed = applicationIdSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const src = await candidateForPool(parsed.data.applicationId);
    if (!src) return fail(NOT_FOUND);
    if (src.anonymized) return fail("Their personal data was removed.");
    const email = src.email.trim().toLowerCase();
    const now = new Date();
    const consent = src.poolConsentAt && (!src.poolExpiresAt || src.poolExpiresAt > now) && addMonthsUtc(src.poolConsentAt, POOL_MONTHS) > now ? src.poolConsentAt : null;

    const result = await db.transaction(async (tx) => {
      // Two clicks at once must not make two records for one person.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`pool-from-candidate:${src.candidateId}`}))`);
      const [existing] = await tx
        .select({ id: poolApplicants.id })
        .from(poolApplicants)
        .where(and(isNull(poolApplicants.anonymizedAt), or(eq(poolApplicants.candidateId, src.candidateId), sql`lower(${poolApplicants.email}) = ${email}`)))
        // A live record first; an archived one is opened (to restore) rather than copied again.
        .orderBy(sql`${poolApplicants.archivedAt} is not null`, poolApplicants.createdAt)
        .limit(1);
      if (existing) return { id: existing.id, created: false };
      const fields = { fullName: src.fullName, email, phone: src.phone, positions: src.position, source: "careers_page" as const, status: "pending_vr" as const };
      const [created] = await tx
        .insert(poolApplicants)
        .values({
          ...fields,
          candidateId: src.candidateId,
          createdBy: actor.id,
          ...(consent ? { consentAt: consent, consentBy: actor.id, consentMethod: "careers_form", consentExpiresAt: addMonthsUtc(consent, POOL_MONTHS) } : {}),
        })
        .returning({ id: poolApplicants.id });
      await writeAudit({ actor, action: "pool.create_from_application", targetType: "pool_applicant", targetId: created.id, after: { ...auditShape(fields), applicationId: parsed.data.applicationId, consent: consent ? "careers_form" : null } }, tx);
      return { id: created.id, created: true };
    });
    refresh(result.id);
    return { ok: true, data: result };
  });
}

export async function archiveApplicant(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return setArchived(actor, input, true);
}

export async function restoreApplicant(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return setArchived(actor, input, false);
}

/** A privacy request: blanks the personal data now, history notes and the careers link included. Status values stay so counts still add up. */
export async function eraseApplicant(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.erase");
    const parsed = eraseSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { applicantId } = parsed.data;
    const stored = await db.transaction(async (tx) => {
      const a = await lockApplicant(tx, applicantId);
      const now = new Date();
      await tx
        .update(poolApplicants)
        .set({
          fullName: "Removed applicant",
          email: null,
          phone: null,
          location: null,
          positions: null,
          sourceDetail: null,
          offerNote: null,
          notes: null,
          consentAt: null,
          consentBy: null,
          consentMethod: null,
          consentExpiresAt: null,
          candidateId: null,
          anonymizedAt: now,
          archivedAt: a.archivedAt ?? now,
          updatedAt: now,
        })
        .where(eq(poolApplicants.id, a.id));
      await tx.update(poolFolderMembers).set({ removedAt: now }).where(and(eq(poolFolderMembers.applicantId, a.id), isNull(poolFolderMembers.removedAt)));
      // Free-text notes in the history could name or describe them; the trigger allows blanking them only once they are erased.
      await tx.update(poolStatusHistory).set({ note: null }).where(and(eq(poolStatusHistory.applicantId, a.id), isNotNull(poolStatusHistory.note)));
      await eraseInterviewTextInTx(tx, a.id);
      await eraseShareDataInTx(tx, a.id, now);
      const files = await eraseFilesInTx(tx, a.id);
      await writeAudit({ actor, action: "pool.erase", targetType: "pool_applicant", targetId: a.id, metadata: { files: files.length } }, tx);
      return files;
    });
    // Stored files go after the commit; a storage failure leaves storage_removed_at empty for the daily job to retry.
    await removeStoredFiles(stored);
    refresh(applicantId);
    return { ok: true, data: undefined };
  });
}

// ---- Folders --------------------------------------------------------------------------------------------------------------

export async function saveFolder(input: unknown): Promise<ActionResult<{ id: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.manage");
    const parsed = folderSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const v = parsed.data;
    try {
      const id = await db.transaction(async (tx) => {
        if (v.id) {
          const [f] = await tx.select().from(poolFolders).where(and(eq(poolFolders.id, v.id), isNull(poolFolders.archivedAt))).for("update");
          if (!f) throw new ActionFailure("That folder was not found.");
          await tx.update(poolFolders).set({ name: v.name, clientId: v.clientId ?? null }).where(eq(poolFolders.id, f.id));
          await writeAudit({ actor, action: "pool.folder_update", targetType: "pool_folder", targetId: f.id, after: { clientId: v.clientId ?? null } }, tx);
          return f.id;
        }
        const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(poolFolders).where(isNull(poolFolders.archivedAt));
        if (n >= MAX_FOLDERS) throw new ActionFailure(`You can have at most ${MAX_FOLDERS} folders. Archive one first.`);
        const [created] = await tx.insert(poolFolders).values({ name: v.name, clientId: v.clientId ?? null, createdBy: actor.id }).returning({ id: poolFolders.id });
        await writeAudit({ actor, action: "pool.folder_create", targetType: "pool_folder", targetId: created.id, after: { clientId: v.clientId ?? null } }, tx);
        return created.id;
      });
      revalidatePath("/talent-pool");
      return { ok: true, data: { id } };
    } catch (error) {
      if (isUniqueViolation(error)) return fail("There is already a folder with that name.");
      throw error;
    }
  });
}

/** Archiving a folder hides it; the people stay in the pool, and their membership rows stay as a record. */
export async function archiveFolder(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.manage");
    const parsed = folderIdSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { id } = parsed.data;
    await db.transaction(async (tx) => {
      const [f] = await tx.select().from(poolFolders).where(and(eq(poolFolders.id, id), isNull(poolFolders.archivedAt))).for("update");
      if (!f) throw new ActionFailure("That folder was not found.");
      await tx.update(poolFolders).set({ archivedAt: new Date() }).where(eq(poolFolders.id, id));
      await writeAudit({ actor, action: "pool.folder_archive", targetType: "pool_folder", targetId: id }, tx);
    });
    revalidatePath("/talent-pool");
    return { ok: true, data: undefined };
  });
}

/** Adds people to a folder and takes others out. Someone archived or erased meanwhile is skipped and counted, not an error. */
export async function setFolderMembers(input: unknown): Promise<ActionResult<{ added: number; removed: number; skipped: number }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.manage");
    const parsed = folderMembersSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { folderId } = parsed.data;
    const remove = [...new Set(parsed.data.remove)];
    const add = [...new Set(parsed.data.add)].filter((id) => !remove.includes(id));
    const result = await db.transaction(async (tx) => {
      const [f] = await tx.select().from(poolFolders).where(and(eq(poolFolders.id, folderId), isNull(poolFolders.archivedAt))).for("update");
      if (!f) throw new ActionFailure("That folder was not found.");
      let added = 0;
      let skipped = 0;
      if (add.length) {
        // FOR SHARE: an archive or erase of these people waits until this finishes, so nobody erased is left in a folder.
        const live = await tx
          .select({ id: poolApplicants.id })
          .from(poolApplicants)
          .where(and(inArray(poolApplicants.id, add), isNull(poolApplicants.archivedAt), isNull(poolApplicants.anonymizedAt)))
          .for("share");
        skipped = add.length - live.length;
        if (live.length) {
          const inserted = await tx
            .insert(poolFolderMembers)
            .values(live.map((a) => ({ folderId, applicantId: a.id, addedBy: actor.id })))
            .onConflictDoNothing()
            .returning({ id: poolFolderMembers.id });
          added = inserted.length;
        }
      }
      let removed = 0;
      if (remove.length) {
        const out = await tx
          .update(poolFolderMembers)
          .set({ removedAt: new Date() })
          .where(and(eq(poolFolderMembers.folderId, folderId), inArray(poolFolderMembers.applicantId, remove), isNull(poolFolderMembers.removedAt)))
          .returning({ id: poolFolderMembers.id });
        removed = out.length;
      }
      await writeAudit({ actor, action: "pool.folder_members", targetType: "pool_folder", targetId: folderId, metadata: { added, removed, skipped } }, tx);
      return { added, removed, skipped };
    });
    refresh();
    for (const id of [...add, ...remove]) revalidatePath(`/talent-pool/${id}`);
    return { ok: true, data: result };
  });
}
