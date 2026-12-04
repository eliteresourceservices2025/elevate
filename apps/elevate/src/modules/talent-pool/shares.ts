import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { ActionFailure } from "@/lib/run-action";
import { shareProblem, type PoolStatus, type ShareProblem } from "./constants";
import { poolApplicants, poolFiles, poolShareItems, poolShareResponses, poolShares } from "./schema";
import type { Tx } from "./service";

// Client links (phase 4): the steps the HR actions (share-actions.ts) and the public side (share-public.ts) share. Not a "use server"
// file, so nothing here is a public endpoint. The token is never stored or logged: only its SHA-256.

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** A new secret for a link, and the hash that is stored. */
export function newShareToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}

const appUrl = () => (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");
export const shareUrl = (token: string) => `${appUrl()}/shared/${token}`;

export const SHARE_NOT_FOUND = "That client link was not found.";
export const SHARE_OFF = "This link is turned off. Make a new one instead.";

/** Locks one link, or fails. */
export async function lockShare(tx: Tx, id: string) {
  const [s] = await tx.select().from(poolShares).where(eq(poolShares.id, id)).for("update");
  if (!s) throw new ActionFailure(SHARE_NOT_FOUND);
  return s;
}

type Candidate = { id: string; fullName: string; problem: ShareProblem | null };

/** The chosen people, locked, each with why they cannot be shared (null when they can). Unknown ids are left out. */
export async function shareCandidates(tx: Tx, applicantIds: string[], now = new Date()): Promise<Candidate[]> {
  if (applicantIds.length === 0) return [];
  const rows = await tx
    .select({ id: poolApplicants.id, fullName: poolApplicants.fullName, status: poolApplicants.status, archivedAt: poolApplicants.archivedAt, anonymizedAt: poolApplicants.anonymizedAt, consentAt: poolApplicants.consentAt, consentExpiresAt: poolApplicants.consentExpiresAt })
    .from(poolApplicants)
    .where(inArray(poolApplicants.id, applicantIds))
    .orderBy(poolApplicants.id)
    .for("share");
  return rows.map((r) => ({ id: r.id, fullName: r.fullName, problem: shareProblem({ ...r, status: r.status as PoolStatus }, now) }));
}

/** Refuses the whole request when anyone chosen cannot be shared, naming up to three of them. */
export function refuseUnshareable(candidates: Candidate[], askedFor: number): void {
  if (candidates.length !== askedFor) throw new ActionFailure("Someone you chose was not found. Reload the page and try again.");
  const bad = candidates.filter((c) => c.problem);
  if (bad.length === 0) return;
  const names = bad.slice(0, 3).map((c) => c.fullName);
  const more = bad.length > 3 ? ` and ${bad.length - 3} more` : "";
  throw new ActionFailure(`${names.join(", ")}${more} cannot be shared yet: record their consent, restore them, or change a closed status first.`);
}

/** The newest active resume and video of each person, attached when they are put on a link. */
export async function newestFiles(tx: Tx, applicantIds: string[]): Promise<Map<string, { resume: string | null; video: string | null }>> {
  const out = new Map(applicantIds.map((id) => [id, { resume: null as string | null, video: null as string | null }]));
  if (applicantIds.length === 0) return out;
  const files = await tx
    .select({ id: poolFiles.id, applicantId: poolFiles.applicantId, kind: poolFiles.kind })
    .from(poolFiles)
    .where(and(inArray(poolFiles.applicantId, applicantIds), eq(poolFiles.state, "active"), inArray(poolFiles.kind, ["resume", "video"])))
    .orderBy(desc(poolFiles.createdAt), desc(poolFiles.id));
  for (const f of files) {
    const slot = out.get(f.applicantId);
    if (!slot) continue;
    if (f.kind === "resume" && !slot.resume) slot.resume = f.id;
    if (f.kind === "video" && !slot.video) slot.video = f.id;
  }
  return out;
}

/** Puts people on a link (after the caller checked them), skipping anyone already on it. Returns how many were added. */
export async function addItemsInTx(tx: Tx, shareId: string, applicantIds: string[], addedBy: string): Promise<number> {
  const current = await tx.select({ applicantId: poolShareItems.applicantId, sortOrder: poolShareItems.sortOrder }).from(poolShareItems).where(and(eq(poolShareItems.shareId, shareId), isNull(poolShareItems.removedAt)));
  const on = new Set(current.map((c) => c.applicantId));
  const fresh = applicantIds.filter((id) => !on.has(id));
  if (fresh.length === 0) return 0;
  const files = await newestFiles(tx, fresh);
  let order = current.reduce((m, c) => Math.max(m, c.sortOrder), -1);
  await tx.insert(poolShareItems).values(
    fresh.map((applicantId) => ({ shareId, applicantId, sortOrder: ++order, resumeFileId: files.get(applicantId)?.resume ?? null, videoFileId: files.get(applicantId)?.video ?? null, addedBy })),
  );
  return fresh.length;
}

/** How many people are on a link now. */
export async function activeItemCount(tx: Tx, shareId: string): Promise<number> {
  const rows = await tx.select({ id: poolShareItems.id }).from(poolShareItems).where(and(eq(poolShareItems.shareId, shareId), isNull(poolShareItems.removedAt)));
  return rows.length;
}

/** For the privacy erase, inside its transaction: the person leaves every link and their answers lose the note and typed name. */
export async function eraseShareDataInTx(tx: Tx, applicantId: string, now = new Date()): Promise<void> {
  await tx.update(poolShareItems).set({ removedAt: now }).where(and(eq(poolShareItems.applicantId, applicantId), isNull(poolShareItems.removedAt)));
  await tx
    .update(poolShareResponses)
    .set({ note: null, responderName: null })
    .where(and(eq(poolShareResponses.applicantId, applicantId), or(isNotNull(poolShareResponses.note), isNotNull(poolShareResponses.responderName))));
}
