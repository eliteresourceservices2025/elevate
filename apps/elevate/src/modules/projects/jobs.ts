import "server-only";
import { addDays, format, parseISO } from "date-fns";
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { tell } from "./notices";
import { boards, cardAssignees, cards } from "./schema";

// The boards' scheduled work, run inside existing daily jobs (src/inngest/functions.ts).

/** Daily: tell assignees once that a task is due tomorrow. `today` is the company's date. Finished and archived cards are left alone. */
export async function runCardDueReminders(today: string): Promise<{ told: number }> {
  const tomorrow = format(addDays(parseISO(today), 1), "yyyy-MM-dd");
  const due: SQL = and(
    eq(cards.dueDate, tomorrow),
    isNull(cards.completedAt),
    isNull(cards.archivedAt),
    sql`${cards.dueNotifiedOn} is distinct from ${cards.dueDate}`,
    sql`exists (select 1 from ${boards} b where b.id = ${cards.boardId} and b.archived_at is null)`,
  )!;
  let told = 0;
  for (const { id } of await db.select({ id: cards.id }).from(cards).where(due)) {
    await db.transaction(async (tx) => {
      // Read again under a lock: it may have been finished, moved or noticed meanwhile.
      const [card] = await tx.select().from(cards).where(and(eq(cards.id, id), due)).for("update");
      if (!card) return;
      await tx.update(cards).set({ dueNotifiedOn: card.dueDate }).where(eq(cards.id, id));
      const assigned = await tx.select({ userId: cardAssignees.userId }).from(cardAssignees).where(eq(cardAssignees.cardId, id));
      told += await tell(tx, card, assigned.map((a) => a.userId), "due");
    });
  }
  return { told };
}
