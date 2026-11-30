"use server";

import { createHash, randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { ForbiddenError, authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { allowRequest } from "@/lib/rate-limit";
import { ActionFailure, fail, runAction, type ActionResult } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import { MAX_FILE_BYTES, extensionOf, kindFromMime, sanitizeFileName, sniffFileKind } from "@/modules/documents/files";
import { BUCKETS, getDocumentStorage } from "@/modules/documents/storage";
import { BAD_CARD_FILE, NOT_ARRIVED, STALE_CARD_UPLOAD } from "./file-rules";
import { MAX_CARD_FILES, MAX_WAITING_CARD_UPLOADS, allows } from "./rules";
import { cardFiles } from "./schema";
import { cardAccess, cardEvent, cardForWrite, touchCard } from "./service";
import { cardUploadSchema, fileRefSchema } from "./validators";

// Files on cards, in the private bucket. Owners and editors add and remove; members open them by 60-second links, each one audited; a
// contractor/VA assigned to the card never sees files. The type is judged by the file's bytes. File names are never audited.

const first = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? "Check the form and try again.";

function refresh(boardId: string) {
  revalidatePath(`/projects/${boardId}`);
}

/** A one-time ticket for the browser to upload one file straight to private storage. */
export async function requestCardUpload(input: unknown): Promise<ActionResult<{ fileId: string; path: string; token: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = cardUploadSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { cardId, name, mime } = parsed.data;
    const kind = kindFromMime(mime)!;
    if (!(await allowRequest("upload", actor.id))) return fail("Too many uploads. Wait a few minutes and try again.");
    const data = await db.transaction(async (tx) => {
      await cardForWrite(tx, actor, cardId, "edit_card");
      const [{ onCard }] = await tx.select({ onCard: sql<number>`count(*)::int` }).from(cardFiles).where(and(eq(cardFiles.cardId, cardId), isNull(cardFiles.removedAt)));
      if (onCard >= MAX_CARD_FILES) throw new ActionFailure(`A task has ${MAX_CARD_FILES} files at most.`);
      // One request at a time per person, so two quick ones cannot pass the limit together.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`card-upload:${actor.id}`}))`);
      const [{ waiting }] = await tx.select({ waiting: sql<number>`count(*)::int` }).from(cardFiles).where(and(eq(cardFiles.uploadedBy, actor.id), isNull(cardFiles.sha256)));
      if (waiting >= MAX_WAITING_CARD_UPLOADS) throw new ActionFailure("You have unfinished uploads. Try again tomorrow.");
      const path = `cards/${cardId}/${randomUUID()}.${extensionOf(kind)}`;
      const { token } = await getDocumentStorage().createSignedUpload(BUCKETS.projects, path);
      const [row] = await tx.insert(cardFiles).values({ cardId, uploadedBy: actor.id, storagePath: path, fileName: sanitizeFileName(name, kind), mime }).returning({ id: cardFiles.id });
      return { fileId: row.id, path, token };
    });
    return { ok: true, data };
  });
}

/** Checks what arrived by its bytes. A file that is not what it claims, or too big, is removed with its row. */
export async function finalizeCardUpload(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = fileRefSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { fileId } = parsed.data;
    const [found] = await db.select().from(cardFiles).where(eq(cardFiles.id, fileId)).limit(1);
    if (!found) return fail(STALE_CARD_UPLOAD);
    if (found.uploadedBy !== actor.id) throw new ForbiddenError("projects.use");
    // Checked first without locks, so the file is only read for someone who may still add it, and the board is not held while it is.
    const { access } = await cardAccess(db, actor, found.cardId);
    if (!allows(access, "edit_card")) throw new ForbiddenError("projects.use");
    const storage = getDocumentStorage();
    const bytes = found.sha256 ? null : await storage.read(BUCKETS.projects, found.storagePath);

    const outcome = await db.transaction(async (tx) => {
      const { card } = await cardForWrite(tx, actor, found.cardId, "edit_card");
      const [file] = await tx.select().from(cardFiles).where(eq(cardFiles.id, fileId)).for("update");
      if (!file) throw new ActionFailure(STALE_CARD_UPLOAD);
      if (file.sha256) return { boardId: card.boardId, error: null };
      if (!bytes) throw new ActionFailure(NOT_ARRIVED);
      const kind = sniffFileKind(bytes);
      if (!kind || kind !== kindFromMime(file.mime) || bytes.length > MAX_FILE_BYTES) {
        // Returned, not thrown: removing the row must be kept.
        await tx.delete(cardFiles).where(eq(cardFiles.id, fileId));
        await storage.remove(BUCKETS.projects, [file.storagePath]);
        return { boardId: card.boardId, error: BAD_CARD_FILE };
      }
      await tx.update(cardFiles).set({ sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }).where(eq(cardFiles.id, fileId));
      await cardEvent(tx, card.id, actor.id, "file_added", null, fileId);
      await writeAudit({ actor, action: "projects.file_add", targetType: "project_card", targetId: card.id, metadata: { fileId, size: bytes.length } }, tx);
      await touchCard(tx, card);
      return { boardId: card.boardId, error: null };
    });
    if (outcome.error) return fail(outcome.error);
    refresh(outcome.boardId);
    return { ok: true, data: undefined };
  });
}

export async function openCardFile(input: unknown): Promise<ActionResult<{ url: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = fileRefSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    if (!(await allowRequest("download", actor.id))) return fail("Too many downloads. Wait a few minutes and try again.");
    const [file] = await db.select().from(cardFiles).where(eq(cardFiles.id, parsed.data.fileId)).limit(1);
    if (!file) throw new ForbiddenError("projects.use");
    const { access } = await cardAccess(db, actor, file.cardId);
    if (!allows(access, "read_board")) throw new ForbiddenError("projects.use");
    if (file.removedAt || !file.sha256) return fail("That file was removed.");
    const url = await getDocumentStorage().createSignedDownload(BUCKETS.projects, file.storagePath, 60, file.fileName);
    await writeAudit({ actor, action: "projects.file_open", targetType: "project_card", targetId: file.cardId, metadata: { fileId: file.id } });
    return { ok: true, data: { url } };
  });
}

/**
 * Destroys the stored file, so something added by mistake is really gone. The row stays, marked removed, with who and when in the history.
 * If storage cannot delete it, nothing changes and the person can try again.
 */
export async function removeCardFile(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = fileRefSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { fileId } = parsed.data;
    const boardId = await db.transaction(async (tx) => {
      const [found] = await tx.select({ cardId: cardFiles.cardId }).from(cardFiles).where(eq(cardFiles.id, fileId)).limit(1);
      if (!found) throw new ForbiddenError("projects.use");
      const { card } = await cardForWrite(tx, actor, found.cardId, "edit_card");
      const [removed] = await tx.update(cardFiles).set({ removedAt: new Date() }).where(and(eq(cardFiles.id, fileId), isNull(cardFiles.removedAt))).returning({ path: cardFiles.storagePath });
      if (!removed) return card.boardId;
      await cardEvent(tx, card.id, actor.id, "file_removed", fileId, null);
      await writeAudit({ actor, action: "projects.file_remove", targetType: "project_card", targetId: card.id, metadata: { fileId } }, tx);
      await touchCard(tx, card);
      // Last, so a failure rolls everything above back.
      await getDocumentStorage().remove(BUCKETS.projects, [removed.path]);
      return card.boardId;
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}
