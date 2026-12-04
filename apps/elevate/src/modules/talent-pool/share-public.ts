import "server-only";
import { and, asc, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { allowRequest, clientIp } from "@/lib/rate-limit";
import { ActionFailure } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import { users } from "@/modules/core/schema";
import { hrUserIds, notify } from "@/modules/notifications/service";
import { SHARE_DECISION_LABELS, isShareToken, shareProblem, type PoolStatus, type ShareDecision } from "./constants";
import { poolApplicants, poolFiles, poolShareItems, poolShareResponses, poolShares } from "./schema";
import { hashToken } from "./shares";

// The public side of client links (phase 4): no account, no cookie, no browser storage. Everything is reached through
// guardShare(token), in this order: token shape, per-address limit, hash lookup, not turned off or expired. Nothing here ever logs
// or audits the token, and an unknown, expired and turned-off link all look the same to the visitor.
// Audit rows have no actor (writeAudit adds the visitor's address and browser, as for ELEVATE Sign outside signers) and carry ids only.

export type PublicShare = { id: string; title: string; message: string | null; showContact: boolean; expiresAt: Date; createdBy: string | null };

export type ShareGuard = { ok: true; share: PublicShare } | { ok: false; reason: "gone" | "busy" };

/** Checks a link from the address bar. "busy" means too many requests from this address; "gone" covers everything else. */
export async function guardShare(token: unknown): Promise<ShareGuard> {
  if (!isShareToken(token)) return { ok: false, reason: "gone" };
  if (!(await allowRequest("sharePublic", await clientIp()))) return { ok: false, reason: "busy" };
  const hash = hashToken(token);
  const [s] = await db
    .select({ id: poolShares.id, title: poolShares.title, message: poolShares.message, showContact: poolShares.showContact, expiresAt: poolShares.expiresAt, createdBy: poolShares.createdBy })
    .from(poolShares)
    .where(and(eq(poolShares.tokenHash, hash), isNull(poolShares.revokedAt), gt(poolShares.expiresAt, sql`now()`)));
  if (!s) return { ok: false, reason: "gone" };
  // Per link as well, keyed by the hash (never the token), only for a live link so guessing cannot fill the limiter.
  if (!(await allowRequest("sharePublicLink", hash))) return { ok: false, reason: "busy" };
  return { ok: true, share: s };
}

/** Too many answers on one link for now; the answer route says 429. */
export class ShareBusyError extends Error {
  constructor() {
    super("Too many answers for now. Please wait a few minutes and try again.");
    this.name = "ShareBusyError";
  }
}

export type PublicPerson = {
  id: string;
  fullName: string;
  positions: string | null;
  location: string | null;
  email: string | null;
  phone: string | null;
  bsnRn: boolean;
  resume: { id: string; isPdf: boolean } | null;
  videoId: string | null;
  /** The client's own latest answer, so the page can show what they already picked. */
  answer: ShareDecision | null;
};

/**
 * The people the client may see now: on the link, with valid consent, in the pool and in an open status (checked on every view, so
 * a consent that ran out or an archive hides them at once). Files are the ones picked when they were added, while still active.
 */
export async function publicPeople(share: PublicShare): Promise<PublicPerson[]> {
  const rows = await db
    .select({ item: poolShareItems, a: poolApplicants })
    .from(poolShareItems)
    .innerJoin(poolApplicants, eq(poolApplicants.id, poolShareItems.applicantId))
    .where(and(eq(poolShareItems.shareId, share.id), isNull(poolShareItems.removedAt)))
    .orderBy(asc(poolShareItems.sortOrder), asc(poolShareItems.addedAt));
  const now = new Date();
  const visible = rows.filter(({ a }) => shareProblem({ ...a, status: a.status as PoolStatus }, now) === null);
  const people: PublicPerson[] = [];
  for (const { item, a } of visible) {
    const resume = item.resumeFileId ? await activeFile(item.resumeFileId, a.id, "resume") : null;
    const video = item.videoFileId ? await activeFile(item.videoFileId, a.id, "video") : null;
    const [last] = await db
      .select({ decision: poolShareResponses.decision })
      .from(poolShareResponses)
      .where(and(eq(poolShareResponses.shareId, share.id), eq(poolShareResponses.applicantId, a.id)))
      .orderBy(desc(poolShareResponses.at), desc(poolShareResponses.id))
      .limit(1);
    people.push({
      id: a.id,
      fullName: a.fullName,
      positions: a.positions,
      location: a.location,
      email: share.showContact ? a.email : null,
      phone: share.showContact ? a.phone : null,
      bsnRn: a.bsnRn,
      resume: resume ? { id: resume.id, isPdf: resume.mimeType === "application/pdf" } : null,
      videoId: video?.id ?? null,
      answer: (last?.decision as ShareDecision | undefined) ?? null,
    });
  }
  return people;
}

async function activeFile(fileId: string, applicantId: string, kind: "resume" | "video") {
  const [f] = await db
    .select({ id: poolFiles.id, bucket: poolFiles.bucket, path: poolFiles.path, fileName: poolFiles.fileName, mimeType: poolFiles.mimeType })
    .from(poolFiles)
    .where(and(eq(poolFiles.id, fileId), eq(poolFiles.applicantId, applicantId), eq(poolFiles.kind, kind), eq(poolFiles.state, "active")));
  return f ?? null;
}

export type SharedFile = { id: string; applicantId: string; bucket: string; path: string; fileName: string; mimeType: string };

/** A resume or video the client may open on this link: the one picked for a person they may see now, still active. Else null. */
export async function sharedFile(share: PublicShare, fileId: string, kind: "resume" | "video"): Promise<SharedFile | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(fileId)) return null;
  const column = kind === "resume" ? poolShareItems.resumeFileId : poolShareItems.videoFileId;
  const [row] = await db
    .select({ a: poolApplicants })
    .from(poolShareItems)
    .innerJoin(poolApplicants, eq(poolApplicants.id, poolShareItems.applicantId))
    .where(and(eq(poolShareItems.shareId, share.id), isNull(poolShareItems.removedAt), eq(column, fileId)))
    .limit(1);
  if (!row || shareProblem({ ...row.a, status: row.a.status as PoolStatus }) !== null) return null;
  const f = await activeFile(fileId, row.a.id, kind);
  return f ? { ...f, applicantId: row.a.id } : null;
}

/** Counts a page view and audits it (ids only). */
export async function recordShareView(shareId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(poolShares).set({ viewCount: sql`${poolShares.viewCount} + 1`, lastViewedAt: new Date() }).where(eq(poolShares.id, shareId));
    await writeAudit({ actor: null, action: "pool.share_viewed", targetType: "pool_share", targetId: shareId }, tx);
  });
}

export async function recordShareFileView(shareId: string, file: { id: string; applicantId: string }, mode: "preview" | "download" | "play"): Promise<void> {
  await writeAudit({ actor: null, action: "pool.share_file_viewed", targetType: "pool_share", targetId: shareId, metadata: { fileId: file.id, applicantId: file.applicantId, mode } });
}

/**
 * Stores a client's answer about one person on the link (the latest answer counts) and tells the link's maker and HR, without the
 * person's name or the note. The person must be someone the client may see now.
 */
export async function recordShareResponse(share: PublicShare, v: { applicantId: string; decision: ShareDecision; note?: string; name?: string }): Promise<void> {
  if (!(await allowRequest("shareRespond", share.id))) throw new ShareBusyError();
  // Who is told is read before the transaction: the maker only while their account is active, and HR.
  const hr = await hrUserIds();
  await db.transaction(async (tx) => {
    // The link is checked again under a lock: it may have been turned off or run out since the page was opened.
    const [live] = await tx
      .select({ id: poolShares.id, createdBy: poolShares.createdBy })
      .from(poolShares)
      .where(and(eq(poolShares.id, share.id), isNull(poolShares.revokedAt), gt(poolShares.expiresAt, sql`now()`)))
      .for("share");
    if (!live) throw new ActionFailure("This link is no longer available.");
    const [maker] = live.createdBy ? await tx.select({ id: users.id }).from(users).where(and(eq(users.id, live.createdBy), isNull(users.archivedAt))) : [];
    // The person is locked (an erase or archive waits for this answer, or this answer sees theirs), then checked on the link.
    const [a] = await tx.select().from(poolApplicants).where(eq(poolApplicants.id, v.applicantId)).for("share");
    const [item] = a ? await tx.select({ id: poolShareItems.id }).from(poolShareItems).where(and(eq(poolShareItems.shareId, share.id), eq(poolShareItems.applicantId, a.id), isNull(poolShareItems.removedAt))) : [];
    if (!a || !item || shareProblem({ ...a, status: a.status as PoolStatus }) !== null) throw new ActionFailure("That person is not on this link anymore.");
    await tx.insert(poolShareResponses).values({ shareId: share.id, applicantId: v.applicantId, decision: v.decision, note: v.note ?? null, responderName: v.name ?? null });
    await writeAudit({ actor: null, action: "pool.share_responded", targetType: "pool_share", targetId: share.id, metadata: { applicantId: v.applicantId, decision: v.decision, note: v.note ? "set" : "empty" } }, tx);
    const people = new Set([...(maker ? [maker.id] : []), ...hr]);
    await notify(
      tx,
      [...people].map((userId) => ({ userId, kind: "pool.share_response", title: `A client answered: ${SHARE_DECISION_LABELS[v.decision].toLowerCase()}`, body: "Open the client link to see who and any note.", link: `/talent-pool/shares/${share.id}` })),
    );
  });
}
