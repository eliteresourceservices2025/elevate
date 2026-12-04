import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { BUCKETS, getDocumentStorage, type Bucket } from "@/modules/documents/storage";
import { MAX_ACTIVE_FILES_PER_KIND, POOL_FILE_KIND_LABELS, type PoolFileKind } from "./constants";
import { poolFiles } from "./schema";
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
