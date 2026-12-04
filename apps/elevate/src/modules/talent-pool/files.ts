import "server-only";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { AuthUser } from "@/lib/auth";
import { authorize } from "@/lib/authz";
import { db } from "@/lib/db";
import { BUCKETS, getDocumentStorage, type Bucket } from "@/modules/documents/storage";
import { MAX_ACTIVE_FILES_PER_KIND, POOL_FILE_KIND_LABELS, type PoolFileKind } from "./constants";
import { poolApplicants, poolFiles } from "./schema";
import type { Tx } from "./service";

// Storage helpers for applicant pool files (file-actions.ts). Not a "use server" file, so nothing here is a public endpoint.

/** Videos have their own bucket; resumes and portfolios sit with the recruiting documents under pool/. */
export function bucketForKind(kind: PoolFileKind): Bucket {
  return kind === "video" ? BUCKETS.poolVideos : BUCKETS.recruiting;
}

export function pathFor(kind: PoolFileKind, applicantId: string, fileId: string, ext: string): string {
  return kind === "video" ? `${applicantId}/${fileId}.${ext}` : `pool/${applicantId}/${fileId}.${ext}`;
}

/** Refuses when the person already has the most active files of this kind. Call with the applicant locked. */
export async function tooManyActive(tx: Tx, applicantId: string, kind: PoolFileKind): Promise<string | null> {
  const [{ n }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(poolFiles)
    .where(and(eq(poolFiles.applicantId, applicantId), eq(poolFiles.kind, kind), eq(poolFiles.state, "active")));
  return n >= MAX_ACTIVE_FILES_PER_KIND ? `Archive an older ${POOL_FILE_KIND_LABELS[kind].toLowerCase()} first (${MAX_ACTIVE_FILES_PER_KIND} at most).` : null;
}

const PLAYBACK_SECONDS = 300;
const DOWNLOAD_SECONDS = 60;
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PoolFileMode = "preview" | "download" | "play";
type Ids = { id: string; applicantId: string };
export type OpenedPoolFile = (Ids & { kind: "download"; url: string }) | (Ids & { kind: "play"; url: string }) | (Ids & { kind: "pdf"; bytes: Uint8Array }) | (Ids & { kind: "docx"; bytes: Uint8Array });

/**
 * An active file of someone still in the pool (archived people included), for people who may see the pool. A preview is the bytes of a
 * PDF or Word file; a download or play is a short storage link. Anything else (a pending, archived or erased file, a video asked for as a
 * preview, a document asked to play, a bad id) is null, which the route shows as not found.
 */
export async function openPoolFile(viewer: AuthUser, id: string, mode: PoolFileMode): Promise<OpenedPoolFile | null> {
  await authorize(viewer, "pool.view");
  if (!UUID.test(id)) return null;
  const [f] = await db
    .select({ id: poolFiles.id, applicantId: poolFiles.applicantId, kind: poolFiles.kind, bucket: poolFiles.bucket, path: poolFiles.path, fileName: poolFiles.fileName, mimeType: poolFiles.mimeType, state: poolFiles.state })
    .from(poolFiles)
    .innerJoin(poolApplicants, and(eq(poolApplicants.id, poolFiles.applicantId), isNull(poolApplicants.anonymizedAt)))
    .where(eq(poolFiles.id, id))
    .limit(1);
  if (!f || f.state !== "active") return null;
  const bucket = f.bucket as Bucket;
  const ids = { id: f.id, applicantId: f.applicantId };
  const storage = getDocumentStorage();
  if (mode === "download") return { ...ids, kind: "download", url: await storage.createSignedDownload(bucket, f.path, DOWNLOAD_SECONDS, f.fileName) };
  if (mode === "play") return f.kind === "video" ? { ...ids, kind: "play", url: await storage.createSignedPlayback(bucket, f.path, PLAYBACK_SECONDS) } : null;
  if (f.kind === "video") return null;
  const bytes = await storage.read(bucket, f.path);
  if (!bytes) return null;
  if (f.mimeType === "application/pdf") return { ...ids, kind: "pdf", bytes };
  if (f.mimeType === DOCX_MIME) return { ...ids, kind: "docx", bytes };
  return null;
}

type Placed = { id: string; bucket: string; path: string; wasPending: boolean };

/** For the privacy erase, inside its transaction (the person locked): every file of the person becomes "erased" and loses its name. Returns what to remove. */
export async function eraseFilesInTx(tx: Tx, applicantId: string): Promise<Placed[]> {
  const live = await tx
    .select({ id: poolFiles.id, bucket: poolFiles.bucket, path: poolFiles.path, state: poolFiles.state })
    .from(poolFiles)
    .where(and(eq(poolFiles.applicantId, applicantId), ne(poolFiles.state, "erased")))
    .for("update");
  if (live.length) await tx.update(poolFiles).set({ state: "erased", fileName: "Removed file" }).where(inArray(poolFiles.id, live.map((f) => f.id)));
  return live.map((f) => ({ id: f.id, bucket: f.bucket, path: f.path, wasPending: f.state === "pending" }));
}

/**
 * After the erase commits: removes the stored objects, bucket by bucket, and records when. A failure is left for the daily job. An
 * upload that was still pending is removed too, but not recorded as done: the browser may still finish it while its upload token
 * lasts, so the daily job removes it again once the token has expired (and finalize removes it at once, see removeErasedUpload).
 */
export async function removeStoredFiles(placed: Placed[]): Promise<void> {
  const buckets = [...new Set(placed.map((p) => p.bucket))];
  for (const bucket of buckets) {
    const batch = placed.filter((p) => p.bucket === bucket);
    try {
      await getDocumentStorage().remove(bucket as Bucket, batch.map((p) => p.path));
    } catch {
      continue;
    }
    const done = batch.filter((p) => !p.wasPending).map((p) => p.id);
    if (done.length) await db.update(poolFiles).set({ storageRemovedAt: new Date() }).where(inArray(poolFiles.id, done));
  }
}

/** An upload whose person was erased while it was on its way: whatever arrived is removed (best effort; the daily job retries). */
export async function removeErasedUpload(row: { bucket: string; path: string }): Promise<void> {
  await getDocumentStorage()
    .remove(row.bucket as Bucket, [row.path])
    .catch(() => {});
}

/**
 * Drops an upload that failed its checks or was abandoned: the stored object first, then the pending row. If storage refuses, the
 * row stays pending so the daily clean-up finds it again (a row is the only record of where the object is).
 */
export async function discardPending(row: { id: string; bucket: string; path: string }): Promise<void> {
  try {
    await getDocumentStorage().remove(row.bucket as Bucket, [row.path]);
  } catch {
    return;
  }
  await db.delete(poolFiles).where(and(eq(poolFiles.id, row.id), eq(poolFiles.state, "pending")));
}
