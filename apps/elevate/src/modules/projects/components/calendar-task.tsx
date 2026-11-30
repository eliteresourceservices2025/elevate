"use client";

import { useDraggable } from "@dnd-kit/core";
import { CalendarDays } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { CalendarCard } from "../card-queries";
import { Initials, PriorityChip } from "./shared";

type Props = {
  card: CalendarCard;
  /** Today in the viewer's zone, to mark overdue tasks. */
  today: string;
  href: string;
  /** Absent for someone who may not change dates. */
  onChangeDate?: (card: CalendarCard) => void;
};

/** One task on the calendar: a short line in a day, a little more in the lists. */
export function CalendarTask({ card, today, href, onChangeDate, compact = false }: Props & { compact?: boolean }) {
  const overdue = !card.done && card.dueDate !== null && card.dueDate < today;
  return (
    <div className={cn("rounded-md border bg-card text-xs", compact ? "px-1 py-0.5" : "p-2 text-sm", overdue && "border-destructive")}>
      <div className="flex items-center gap-1">
        {/* draggable={false}: the browser's own link dragging would get in the way of moving the task */}
        <Link href={href} scroll={false} draggable={false} className={cn("min-w-0 flex-1 font-medium underline-offset-4 hover:underline", compact && "line-clamp-2 break-words", card.done && "text-muted-foreground line-through")} title={card.title}>
          {card.title}
        </Link>
        {card.done ? <span className="sr-only">Done</span> : null}
        {onChangeDate ? (
          <Button type="button" variant="ghost" size={compact ? "icon-xs" : "icon-sm"} aria-label={`Change date of ${card.title}`} title="Change date" onClick={() => onChangeDate(card)}>
            <CalendarDays aria-hidden />
          </Button>
        ) : null}
      </div>
      {overdue ? <span className="font-medium text-destructive">Overdue</span> : null}
      {compact ? null : (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="flex gap-1">
            <PriorityChip priority={card.priority} />
            {card.ticketRef ? <span className="font-mono">{card.ticketRef}</span> : null}
          </span>
          <Initials people={card.assignees} />
        </div>
      )}
    </div>
  );
}

/** A task that can be picked up with a mouse or a finger. `fixed` where there is nowhere to drop it. */
export function DraggableTask({ disabled, fixed = false, ...props }: Props & { compact?: boolean; disabled: boolean; fixed?: boolean }) {
  const movable = Boolean(props.onChangeDate) && !fixed;
  const { listeners, setNodeRef, isDragging } = useDraggable({ id: props.card.id, disabled: disabled || !movable });
  return (
    <li ref={setNodeRef} {...listeners} data-draggable={movable ? "" : undefined} className={cn(movable && "cursor-grab touch-manipulation active:cursor-grabbing", isDragging && "opacity-40")}>
      <CalendarTask {...props} />
    </li>
  );
}
