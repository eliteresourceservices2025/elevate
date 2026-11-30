"use client";

import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatDateOnly } from "@/lib/time";
import type { AssigneeCard } from "../card-queries";
import { Checklist } from "./checklist";
import { Comments } from "./comments";
import { PriorityChip } from "./shared";

/**
 * The whole of what someone assigned to a card (and not on its board) sees: title, dates, priority, done or not, checklist and comments.
 * Nothing about the board is passed in, so nothing about it can show.
 */
export function AssigneeCardPanel({ card, closeHref }: { card: AssigneeCard; closeHref: string }) {
  const router = useRouter();
  return (
    <Sheet open onOpenChange={(open) => !open && router.push(closeHref, { scroll: false })}>
      <SheetContent className="gap-5 overflow-y-auto p-4 data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <SheetHeader className="p-0 pr-10">
          <SheetTitle className="text-lg break-words">{card.title}</SheetTitle>
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <Badge variant={card.completed ? "success" : "outline"}>{card.completed ? "Done" : "Not done"}</Badge>
            <PriorityChip priority={card.priority} />
            {card.startDate ? <span>Starts {formatDateOnly(card.startDate)}</span> : null}
            <span>{card.dueDate ? `Due ${formatDateOnly(card.dueDate)}` : "No due date"}</span>
          </p>
        </SheetHeader>
        <Checklist cardId={card.id} items={card.items} canTick canEdit={false} />
        <Comments cardId={card.id} comments={card.comments} canComment isOwner={false} mentionable={[]} />
      </SheetContent>
    </Sheet>
  );
}
