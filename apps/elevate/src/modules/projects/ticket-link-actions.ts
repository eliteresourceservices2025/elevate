"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { ForbiddenError, authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { ActionFailure, fail, runAction, type ActionResult } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import { canHandle } from "@/modules/support/ticket-service";
import { boardMembers, cards } from "./schema";
import { assertLive, boardAccess, insertCard } from "./service";
import { ticketOwner } from "./ticket-link";
import { cardFromTicketSchema } from "./validators";

/**
 * Makes a task from a support ticket. Needs both handling the ticket and editing the board. The card takes the title the handler types
 * and nothing from the ticket: ticket text is encrypted and card titles are not. One live task per ticket.
 */
export async function createCardFromTicket(input: unknown): Promise<ActionResult<{ cardId: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "projects.use");
    const parsed = cardFromTicketSchema.safeParse(input);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Check the form and try again.");
    const { ticketId, boardId, columnId, title } = parsed.data;
    const cardId = await db.transaction(async (tx) => {
      // The ticket is held first, so two handlers cannot both make its task.
      const ticket = await ticketOwner(tx, ticketId, true);
      if (!ticket || !(await canHandle(tx, actor, ticket))) throw new ForbiddenError("support.handle");
      const { board, role } = await boardAccess(tx, actor, boardId, { lock: true });
      if (role === "viewer") throw new ForbiddenError("projects.use");
      assertLive(board);
      const [taken] = await tx.select({ id: cards.id }).from(cards).where(and(eq(cards.ticketId, ticketId), isNull(cards.archivedAt))).limit(1);
      if (taken) throw new ActionFailure("This ticket already has a task.");
      // A staff member can send a ticket and also be on boards: its task must not go where they can read it.
      const [member] = await tx.select({ id: boardMembers.userId }).from(boardMembers).where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.userId, ticket.requesterUserId))).limit(1);
      if (member) throw new ActionFailure("The person who sent the ticket is on that board. Choose another board.");
      const id = await insertCard(tx, actor, { boardId, columnId, title, ticketId });
      await writeAudit({ actor, action: "projects.card_from_ticket", targetType: "project_card", targetId: id, metadata: { ticketId } }, tx);
      return id;
    });
    revalidatePath(`/support-desk/${ticketId}`);
    revalidatePath(`/projects/${boardId}`);
    return { ok: true, data: { cardId } };
  });
}
