import "server-only";
import { ForbiddenError } from "@/lib/authz";
import { notify } from "@/modules/notifications/service";
import { authzUsers } from "@/modules/support/ticket-service";
import { cardWatchers } from "./schema";
import { cardAccess, type Executor } from "./service";
import type { Access } from "./rules";

// Who hears about a card. A notice says what happened, never which card or what was written, and goes only to people who can open the
// card at the moment it is sent. No email.

export const NOTICES = {
  assigned: { kind: "projects.assigned", title: "A task was assigned to you" },
  mention: { kind: "projects.mention", title: "You were mentioned on a task" },
  comment: { kind: "projects.comment", title: "New comment on a task you watch" },
  due: { kind: "projects.due", title: "A task of yours is due tomorrow" },
} as const;

export async function watch(tx: Executor, cardId: string, userIds: readonly string[]) {
  if (userIds.length === 0) return;
  await tx.insert(cardWatchers).values(userIds.map((userId) => ({ cardId, userId }))).onConflictDoNothing();
}

/** Of these people, the ones who can open the card now, with how. */
export async function openers(executor: Executor, cardId: string, userIds: readonly string[]): Promise<Map<string, Access>> {
  const out = new Map<string, Access>();
  for (const [id, user] of await authzUsers(executor, userIds)) {
    try {
      out.set(id, (await cardAccess(executor, user, cardId)).access);
    } catch (error) {
      if (!(error instanceof ForbiddenError)) throw error;
    }
  }
  return out;
}

/** Sends one kind of notice to those of these people who can open the card; members get the board, others their task list. */
export async function tell(tx: Executor, card: { id: string; boardId: string }, userIds: readonly string[], what: keyof typeof NOTICES): Promise<number> {
  const can = await openers(tx, card.id, userIds);
  // eslint-disable-next-line security/detect-object-injection -- `what` is a typed key
  const notice = NOTICES[what];
  await notify(
    tx,
    [...can].map(([userId, access]) => ({ userId, ...notice, link: access === "assignee" ? `/tasks?card=${card.id}` : `/projects/${card.boardId}?card=${card.id}` })),
  );
  return can.size;
}
