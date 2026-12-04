"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { ActionFailure, fail, runAction, type ActionResult } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import { clients } from "@/modules/people/schema";
import { MAX_SHARE_PEOPLE, shareExpiry, shareState } from "./constants";
import { poolShareItems, poolShares } from "./schema";
import type { Tx } from "./service";
import { SHARE_OFF, activeItemCount, addItemsInTx, lockShare, newShareToken, refuseUnshareable, shareCandidates, shareUrl } from "./shares";
import { extendShareSchema, shareEditSchema, shareIdSchema, shareItemSchema, shareItemsSchema, shareSchema } from "./validators";

// Client links (docs/modules/talent-pool.md, phase 4). Every export here is a public endpoint: requireUser() first, then
// authorize("pool.share"), then Zod. The full link is returned only when it is made or replaced, and never logged or audited.
// Audit rows carry ids, counts and which fields are filled, never names, titles or messages.

const first = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? "Check the form and try again.";
const refresh = (shareId?: string) => {
  revalidatePath("/talent-pool/shares");
  if (shareId) revalidatePath(`/talent-pool/shares/${shareId}`);
};

async function checkClient(tx: Tx, clientId: string | undefined) {
  if (!clientId) return null;
  const [c] = await tx.select({ id: clients.id }).from(clients).where(eq(clients.id, clientId));
  if (!c) throw new ActionFailure("That client was not found.");
  return c.id;
}

const filled = (v: unknown) => (v === undefined || v === null || v === "" ? "empty" : "set");
const uniqueIds = (ids: string[]) => [...new Set(ids)];

/** A new link with the chosen people (each with valid consent, in the pool and in an open status). Returns the link once. */
export async function createShare(input: unknown): Promise<ActionResult<{ id: string; url: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.share");
    const parsed = shareSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const v = parsed.data;
    const ids = uniqueIds(v.applicantIds);
    const { token, hash } = newShareToken();
    const id = await db.transaction(async (tx) => {
      refuseUnshareable(await shareCandidates(tx, ids), ids.length);
      const clientId = await checkClient(tx, v.clientId);
      const now = new Date();
      const [s] = await tx
        .insert(poolShares)
        .values({ title: v.title, clientId, clientLabel: v.clientLabel ?? null, tokenHash: hash, showContact: v.showContact, message: v.message ?? null, expiresAt: shareExpiry(now, v.days), createdBy: actor.id })
        .returning({ id: poolShares.id });
      const added = await addItemsInTx(tx, s.id, ids, actor.id);
      await writeAudit(
        { actor, action: "pool.share_create", targetType: "pool_share", targetId: s.id, metadata: { people: added, days: v.days, showContact: v.showContact, clientId, clientLabel: filled(v.clientLabel), message: filled(v.message) } },
        tx,
      );
      return s.id;
    });
    refresh(id);
    return { ok: true, data: { id, url: shareUrl(token) } };
  });
}

/** The title, client, message and contact switch of a link that is not turned off. */
export async function updateShare(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.share");
    const parsed = shareEditSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const v = parsed.data;
    await db.transaction(async (tx) => {
      const s = await lockShare(tx, v.id);
      if (s.revokedAt) throw new ActionFailure(SHARE_OFF);
      const clientId = await checkClient(tx, v.clientId);
      await tx.update(poolShares).set({ title: v.title, clientId, clientLabel: v.clientLabel ?? null, message: v.message ?? null, showContact: v.showContact, updatedAt: new Date() }).where(eq(poolShares.id, s.id));
      await writeAudit(
        { actor, action: "pool.share_update", targetType: "pool_share", targetId: s.id, before: { showContact: s.showContact, clientId: s.clientId }, after: { showContact: v.showContact, clientId, title: "set", clientLabel: filled(v.clientLabel), message: filled(v.message) } },
        tx,
      );
    });
    refresh(v.id);
    return { ok: true, data: undefined };
  });
}

/** Lets a link run for a number of days from now (an expired one comes back). A turned-off link cannot be extended. */
export async function extendShare(input: unknown): Promise<ActionResult<{ expiresAt: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.share");
    const parsed = extendShareSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const v = parsed.data;
    const expiresAt = await db.transaction(async (tx) => {
      const s = await lockShare(tx, v.id);
      if (s.revokedAt) throw new ActionFailure(SHARE_OFF);
      const next = shareExpiry(new Date(), v.days);
      await tx.update(poolShares).set({ expiresAt: next, updatedAt: new Date() }).where(eq(poolShares.id, s.id));
      await writeAudit({ actor, action: "pool.share_extend", targetType: "pool_share", targetId: s.id, before: { expiresAt: s.expiresAt.toISOString() }, after: { expiresAt: next.toISOString() }, metadata: { days: v.days } }, tx);
      return next;
    });
    refresh(v.id);
    return { ok: true, data: { expiresAt: expiresAt.toISOString() } };
  });
}

/** Turns a link off for good: it shows nothing from now on. */
export async function revokeShare(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.share");
    const parsed = shareIdSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    await db.transaction(async (tx) => {
      const s = await lockShare(tx, parsed.data.id);
      if (s.revokedAt) throw new ActionFailure("It is already turned off.");
      await tx.update(poolShares).set({ revokedAt: new Date(), updatedAt: new Date() }).where(eq(poolShares.id, s.id));
      await writeAudit({ actor, action: "pool.share_revoke", targetType: "pool_share", targetId: s.id, metadata: { state: shareState(s) } }, tx);
    });
    refresh(parsed.data.id);
    return { ok: true, data: undefined };
  });
}

/** Replaces the link's secret: the old link stops working at once and the new one is returned once (for a lost or forwarded link). */
export async function rotateShareLink(input: unknown): Promise<ActionResult<{ url: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.share");
    const parsed = shareIdSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { token, hash } = newShareToken();
    await db.transaction(async (tx) => {
      const s = await lockShare(tx, parsed.data.id);
      if (s.revokedAt) throw new ActionFailure(SHARE_OFF);
      if (s.expiresAt <= new Date()) throw new ActionFailure("This link has expired. Extend it first.");
      await tx.update(poolShares).set({ tokenHash: hash, updatedAt: new Date() }).where(eq(poolShares.id, s.id));
      await writeAudit({ actor, action: "pool.share_rotate", targetType: "pool_share", targetId: s.id }, tx);
    });
    refresh(parsed.data.id);
    return { ok: true, data: { url: shareUrl(token) } };
  });
}

/** Adds people to a link that is not turned off (50 at most on one link). People already on it are skipped. */
export async function addShareItems(input: unknown): Promise<ActionResult<{ added: number; skipped: number }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.share");
    const parsed = shareItemsSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const ids = uniqueIds(parsed.data.applicantIds);
    const result = await db.transaction(async (tx) => {
      const s = await lockShare(tx, parsed.data.shareId);
      if (s.revokedAt) throw new ActionFailure(SHARE_OFF);
      refuseUnshareable(await shareCandidates(tx, ids), ids.length);
      const before = await activeItemCount(tx, s.id);
      const added = await addItemsInTx(tx, s.id, ids, actor.id);
      if (before + added > MAX_SHARE_PEOPLE) throw new ActionFailure(`A link holds ${MAX_SHARE_PEOPLE} people at most. Make a second link instead.`);
      if (added) {
        await tx.update(poolShares).set({ updatedAt: new Date() }).where(eq(poolShares.id, s.id));
        await writeAudit({ actor, action: "pool.share_add", targetType: "pool_share", targetId: s.id, metadata: { added, skipped: ids.length - added } }, tx);
      }
      return { added, skipped: ids.length - added };
    });
    refresh(parsed.data.shareId);
    return { ok: true, data: result };
  });
}

/** Takes one person off a link; they disappear from it at once. Their earlier answers stay in the link's history. */
export async function removeShareItem(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "pool.share");
    const parsed = shareItemSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const v = parsed.data;
    await db.transaction(async (tx) => {
      const s = await lockShare(tx, v.shareId);
      const removed = await tx
        .update(poolShareItems)
        .set({ removedAt: new Date() })
        .where(and(eq(poolShareItems.shareId, s.id), eq(poolShareItems.applicantId, v.applicantId), isNull(poolShareItems.removedAt)))
        .returning({ id: poolShareItems.id });
      if (removed.length === 0) throw new ActionFailure("They are not on this link.");
      await writeAudit({ actor, action: "pool.share_remove", targetType: "pool_share", targetId: s.id, metadata: { applicantId: v.applicantId } }, tx);
    });
    refresh(v.shareId);
    return { ok: true, data: undefined };
  });
}
