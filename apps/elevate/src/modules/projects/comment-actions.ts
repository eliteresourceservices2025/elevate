"use server";

import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { ForbiddenError, authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { fieldCrypto } from "@/lib/crypto";
import { db } from "@/lib/db";
import { allowRequest } from "@/lib/rate-limit";
import { ActionFailure, fail, runAction, type ActionResult } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import { extractMentions } from "@/modules/messages/mentions";
import { tell, watch } from "./notices";
import { cardCommentRevisions, cardComments, cardWatchers } from "./schema";
import { ARCHIVED_CARD, assertLive, cardAccess, cardEvent, cardForWrite, commentContext, revisionContext, touchCard, type Tx } from "./service";
import { addCommentSchema, commentRefSchema, editCommentSchema, watchingSchema } from "./validators";

// Comments on a card: board owners and editors, and the card's assignee. Encrypted, never rewritten (an edit adds a revision) and never
// deleted (a removed one keeps its row and shows no text). Notices and audit rows never carry what was written.

const first = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? "Check the form and try again.";
const REMOVED = "That comment was removed.";
const BUSY = "You have sent several messages. Please wait a few minutes.";
type Actor = Awaited<ReturnType<typeof requireUser>>;

function refresh(boardId: string) {
  revalidatePath("/tasks");
  revalidatePath(`/projects/${boardId}`);
}

export async function addComment(input: unknown): Promise<ActionResult<{ id: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.my_tasks", { ownerUserId: actor.id });
    const parsed = addCommentSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    if (!(await allowRequest("reportMessage", actor.id))) return fail(BUSY);
    const { cardId, body } = parsed.data;
    const id = randomUUID();
    const boardId = await db.transaction(async (tx) => {
      const { card } = await cardForWrite(tx, actor, cardId, "comment");
      await tx.insert(cardComments).values({ id, cardId, authorUserId: actor.id, bodyEnc: fieldCrypto().encrypt(body, commentContext(id)) });
      await watch(tx, cardId, [actor.id]);
      await cardEvent(tx, cardId, actor.id, "comment", null, id);
      await writeAudit({ actor, action: "projects.comment_add", targetType: "project_card", targetId: cardId, metadata: { commentId: id } }, tx);
      await touchCard(tx, card);

      const mentioned = extractMentions(body).filter((userId) => userId !== actor.id);
      await tell(tx, card, mentioned, "mention");
      const watching = await tx.select({ userId: cardWatchers.userId }).from(cardWatchers).where(eq(cardWatchers.cardId, cardId));
      await tell(tx, card, watching.map((w) => w.userId).filter((userId) => userId !== actor.id && !mentioned.includes(userId)), "comment");
      return card.boardId;
    });
    refresh(boardId);
    return { ok: true, data: { id } };
  });
}

/** The comment and its card, locked. A missing comment reads the same as a card you may not see. */
async function commentForWrite(tx: Tx, actor: Actor, commentId: string) {
  const [found] = await tx.select({ cardId: cardComments.cardId }).from(cardComments).where(eq(cardComments.id, commentId)).limit(1);
  if (!found) throw new ForbiddenError("projects.use");
  const { card, access } = await cardForWrite(tx, actor, found.cardId, "comment");
  const [comment] = await tx.select().from(cardComments).where(eq(cardComments.id, commentId)).for("update");
  return { card, access, comment };
}

export async function editComment(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.my_tasks", { ownerUserId: actor.id });
    const parsed = editCommentSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    if (!(await allowRequest("reportMessage", actor.id))) return fail(BUSY);
    const { commentId, body } = parsed.data;
    const boardId = await db.transaction(async (tx) => {
      const { card, comment } = await commentForWrite(tx, actor, commentId);
      if (comment.authorUserId !== actor.id) throw new ForbiddenError("projects.use");
      if (comment.removedAt) throw new ActionFailure(REMOVED);
      const revisionId = randomUUID();
      await tx.insert(cardCommentRevisions).values({ id: revisionId, commentId, bodyEnc: fieldCrypto().encrypt(body, revisionContext(commentId, revisionId)) });
      await cardEvent(tx, card.id, actor.id, "comment_edit", null, commentId);
      await writeAudit({ actor, action: "projects.comment_edit", targetType: "project_card", targetId: card.id, metadata: { commentId } }, tx);
      await touchCard(tx, card);
      return card.boardId;
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

/** By the author, or by an owner of the board, so something pasted by mistake can be taken down. */
export async function removeComment(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.my_tasks", { ownerUserId: actor.id });
    const parsed = commentRefSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { commentId } = parsed.data;
    const boardId = await db.transaction(async (tx) => {
      const { card, access, comment } = await commentForWrite(tx, actor, commentId);
      if (comment.authorUserId !== actor.id && access !== "owner") throw new ForbiddenError("projects.use");
      if (comment.removedAt) return card.boardId;
      await tx.update(cardComments).set({ removedAt: new Date() }).where(eq(cardComments.id, commentId));
      await cardEvent(tx, card.id, actor.id, "comment_remove", commentId, null);
      await writeAudit({ actor, action: "projects.comment_remove", targetType: "project_card", targetId: card.id, metadata: { commentId } }, tx);
      await touchCard(tx, card);
      return card.boardId;
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}

/** Whether this person is told about new comments on a card. Their own setting, so a viewer may change it too. */
export async function setWatching(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.my_tasks", { ownerUserId: actor.id });
    const parsed = watchingSchema.safeParse(input);
    if (!parsed.success) return fail(first(parsed.error));
    const { cardId, watching } = parsed.data;
    const boardId = await db.transaction(async (tx) => {
      const { card, board } = await cardAccess(tx, actor, cardId, { lock: true });
      assertLive(board);
      if (card.archivedAt) throw new ActionFailure(ARCHIVED_CARD);
      if (watching) await watch(tx, cardId, [actor.id]);
      else await tx.delete(cardWatchers).where(and(eq(cardWatchers.cardId, cardId), eq(cardWatchers.userId, actor.id)));
      return card.boardId;
    });
    refresh(boardId);
    return { ok: true, data: undefined };
  });
}
