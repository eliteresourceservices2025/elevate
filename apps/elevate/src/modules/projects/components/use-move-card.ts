"use client";

import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/confirm-dialog";
import { toast } from "@/components/feedback-dialog";
import { updateTicket } from "@/modules/support/ticket-actions";
import { moveCard } from "../card-actions";
import { useRun } from "./use-run";

/**
 * Moves a card. When that finishes a task made from a support ticket (and the person may resolve the ticket), asks whether to resolve
 * the ticket too. `ticketRef` is the card's ticket number, for the question.
 */
export function useMoveCard() {
  const router = useRouter();
  const confirm = useConfirm();
  const { run, pending } = useRun();
  const move = (input: { cardId: string; columnId: string; beforeCardId: string | null }, ticketRef: string | null, failed?: () => void) =>
    run(
      () => moveCard(input),
      async ({ resolveTicketId }) => {
        if (!resolveTicketId) return;
        const ref = ticketRef ?? "the ticket";
        if (!(await confirm({ title: `Resolve ${ref} too?`, description: "The person who sent it is told that their ticket was resolved. They do not see the task.", confirmLabel: "Resolve ticket", cancelLabel: "Not yet" }))) return;
        const result = await updateTicket({ ticketId: resolveTicketId, status: "resolved" });
        if (!result.ok) return void toast.error(result.error);
        router.refresh();
      },
      failed,
    );
  return { move, pending };
}
