"use server";

import { createHash, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { ActionFailure, fail, runAction, type ActionResult } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import { safeFileName } from "@/modules/announcements/content-files";
import { MAX_FILE_BYTES, VIDEO_HEAD_BYTES, VIDEO_TYPES, extensionOf, kindFromMime, mimeOf, sniffFileKind, sniffVideoKind, videoKindFromMime } from "@/modules/documents/files";
import { getDocumentStorage, type Bucket } from "@/modules/documents/storage";
import { MAX_POOL_VIDEO_BYTES } from "./constants";
import { bucketForKind, discardPending, pathFor, removeErasedUpload, tooManyActive } from "./files";
import { poolFiles } from "./schema";
import { lockLiveApplicant } from "./service";
import { poolFileIdSchema, requestPoolFileSchema } from "./validators";

// Resumes, portfolios and video resumes of people in the applicant pool (docs/modules/talent-pool.md). Three steps, so a large file
// never passes through a server request: request (a pending row and a one-time token), the browser uploads straight to storage, then
// finalize (the server checks the real type by the file's bytes and makes it active). Audit rows carry ids, kind and size, never the
// file name.

const first = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? "Check the form and try again.";
const DOC_KINDS = new Set(["pdf", "docx"]);
const PENDING_LIMIT = 20;
const NOT_FOUND = "That upload was not found.";
const refresh = (applicantId: string) => revalidatePath(`/talent-pool/${applicantId}`);

export type PoolFileTicket = { id: string; bucket: string; path: string; token: string; contentType: string };

/** Step 1: checks the declared type and size, records a pending row and returns a one-time upload token for exactly its path. */
export async function requestPoolFileUpload(input: unknown): Promise<ActionResult<PoolFileTicket>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.manage");
    const parsed = requestPoolFileSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const v = parsed.data;

    let mime: string;
    let ext: string;
    if (v.kind === "video") {
      const kind = videoKindFromMime(v.mimeType);
      if (!kind) return fail("Add an MP4 or WebM video.");
      if (v.sizeBytes > MAX_POOL_VIDEO_BYTES) return fail("A video can be up to 200 MB.");
      mime = VIDEO_TYPES[kind].mime;
      ext = VIDEO_TYPES[kind].extension;
    } else {
      const kind = kindFromMime(v.mimeType);
      if (!kind || !DOC_KINDS.has(kind)) return fail("Attach a PDF or Word document.");
      if (v.sizeBytes > MAX_FILE_BYTES) return fail("A file can be up to 10 MB.");
      mime = mimeOf(kind);
      ext = extensionOf(kind);
    }

    const id = randomUUID();
    const bucket = bucketForKind(v.kind);
    const path = pathFor(v.kind, v.applicantId, id, ext);
    await db.transaction(async (tx) => {
      await lockLiveApplicant(tx, v.applicantId);
      const tooMany = await tooManyActive(tx, v.applicantId, v.kind);
      if (tooMany) throw new ActionFailure(tooMany);
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(poolFiles).where(and(eq(poolFiles.uploadedBy, actor.id), eq(poolFiles.state, "pending"), sql`${poolFiles.createdAt} > now() - interval '1 day'`));
      if (n >= PENDING_LIMIT) throw new ActionFailure("Too many uploads are unfinished. Wait for them, or try again tomorrow.");
      const fileName = safeFileName(v.fileName, `${v.kind}.${ext}`);
      await tx.insert(poolFiles).values({ id, applicantId: v.applicantId, kind: v.kind, bucket, path, fileName, mimeType: mime, sizeBytes: v.sizeBytes, uploadedBy: actor.id });
    });
    const { token } = await getDocumentStorage().createSignedUpload(bucket, path);
    return { ok: true, data: { id, bucket, path, token, contentType: mime } };
  });
}

/**
 * A pending upload that belongs to the person asking. Anyone else's, or a finished one, reads as not found. One of their own whose
 * person was erased meanwhile also reads as not found, after whatever arrived in storage is removed.
 */
async function ownPending(actorId: string, id: string) {
  const [row] = await db.select().from(poolFiles).where(eq(poolFiles.id, id)).limit(1);
  if (!row || row.uploadedBy !== actorId) return null;
  if (row.state === "erased" && row.storageRemovedAt === null) await removeErasedUpload(row);
  return row.state === "pending" ? row : null;
}

/** Step 3: checks what the stored file really is. A failing file is removed with its row. */
export async function finalizePoolFileUpload(input: unknown): Promise<ActionResult<{ id: string; kind: string; fileName: string; sizeBytes: number }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.manage");
    const parsed = poolFileIdSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const row = await ownPending(actor.id, parsed.data.id);
    if (!row) return fail(NOT_FOUND);
    const reject = async (error: string) => {
      await discardPending(row);
      return fail(error);
    };
    const bucket = row.bucket as Bucket;
    const storage = getDocumentStorage();

    let sha256: string;
    let size: number;
    if (row.kind === "video") {
      const head = await storage.head(bucket, row.path, VIDEO_HEAD_BYTES);
      if (!head) return reject("We did not receive the video. Try uploading it again.");
      if (head.size <= 0 || head.size > MAX_POOL_VIDEO_BYTES) return reject("A video can be up to 200 MB.");
      const kind = sniffVideoKind(head.bytes);
      if (!kind) return reject("That file is not an MP4 or WebM video, so it was not saved.");
      if (VIDEO_TYPES[kind].mime !== row.mimeType) return reject("The file does not match the type you chose, so it was not saved.");
      sha256 = createHash("sha256").update(head.bytes).digest("hex"); // of the first bytes only: a video is never read whole here
      size = head.size;
    } else {
      const head = await storage.head(bucket, row.path, 1);
      if (!head) return reject("We did not receive the file. Try uploading it again.");
      if (head.size <= 0 || head.size > MAX_FILE_BYTES) return reject("A file can be up to 10 MB.");
      const bytes = await storage.read(bucket, row.path);
      if (!bytes || bytes.length === 0 || bytes.length > MAX_FILE_BYTES) return reject("We did not receive the file. Try uploading it again.");
      const kind = sniffFileKind(bytes);
      if (!kind || !DOC_KINDS.has(kind)) return reject("That file is not a PDF or Word document (or it contains macros), so it was not saved.");
      if (mimeOf(kind) !== row.mimeType) return reject("The file does not match the type you chose, so it was not saved.");
      sha256 = createHash("sha256").update(bytes).digest("hex");
      size = bytes.length;
    }

    try {
      const done = await db.transaction(async (tx) => {
        await lockLiveApplicant(tx, row.applicantId);
        const tooMany = await tooManyActive(tx, row.applicantId, row.kind as "resume" | "portfolio" | "video");
        if (tooMany) throw new ActionFailure(tooMany);
        const [r] = await tx
          .update(poolFiles)
          .set({ state: "active", sha256, sizeBytes: size })
          .where(and(eq(poolFiles.id, row.id), eq(poolFiles.state, "pending")))
          .returning({ id: poolFiles.id, kind: poolFiles.kind, fileName: poolFiles.fileName, sizeBytes: poolFiles.sizeBytes });
        if (!r) throw new ActionFailure(NOT_FOUND);
        await writeAudit({ actor, action: "pool.file_add", targetType: "pool_file", targetId: r.id, metadata: { applicantId: row.applicantId, kind: r.kind, sizeBytes: r.sizeBytes } }, tx);
        return r;
      });
      refresh(row.applicantId);
      return { ok: true, data: done };
    } catch (e) {
      // The person was archived or filled up while this uploaded: the file is not kept.
      if (e instanceof ActionFailure && e.message !== NOT_FOUND) await discardPending(row);
      throw e;
    }
  });
}

/** Abandons a requested upload (for example the browser upload failed or was cancelled). */
export async function cancelPoolFileUpload(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.manage");
    const parsed = poolFileIdSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const row = await ownPending(actor.id, parsed.data.id);
    if (!row) return fail(NOT_FOUND);
    await discardPending(row);
    return { ok: true, data: undefined };
  });
}

/** Takes an active file off the profile. The stored file stays until the person is erased or retention removes it. */
export async function archivePoolFile(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.manage");
    const parsed = poolFileIdSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const applicantId = await db.transaction(async (tx) => {
      const [f] = await tx.select().from(poolFiles).where(eq(poolFiles.id, parsed.data.id)).for("update");
      if (!f || f.state !== "active") throw new ActionFailure("That file was not found.");
      await lockLiveApplicant(tx, f.applicantId);
      await tx.update(poolFiles).set({ state: "archived", archivedAt: new Date() }).where(eq(poolFiles.id, f.id));
      await writeAudit({ actor, action: "pool.file_archive", targetType: "pool_file", targetId: f.id, metadata: { applicantId: f.applicantId, kind: f.kind } }, tx);
      return f.applicantId;
    });
    refresh(applicantId);
    return { ok: true, data: undefined };
  });
}
