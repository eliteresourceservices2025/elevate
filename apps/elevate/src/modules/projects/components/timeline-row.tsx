"use client";

import { useDraggable } from "@dnd-kit/core";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { formatDateOnly } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { TimelineCard } from "../card-queries";
import { barFor, dragged, type Dates, type Grab, type Range } from "../timeline";

export const datesText = ({ startDate, dueDate }: Dates): string => {
  if (startDate && dueDate && startDate !== dueDate) return `${formatDateOnly(startDate)} to ${formatDateOnly(dueDate)}`;
  const one = dueDate ?? startDate;
  return one ? formatDateOnly(one) : "No dates";
};

/** Words beside the title, so colour is never the only sign. */
export function Status({ card, today }: { card: TimelineCard; today: string }) {
  if (card.startDate && card.dueDate && card.startDate > card.dueDate) return <span className="shrink-0 text-xs font-medium text-warning">Check dates</span>;
  if (!card.done && card.dueDate && card.dueDate < today) return <span className="shrink-0 text-xs font-medium text-destructive">Overdue</span>;
  return card.done ? <span className="sr-only">Done</span> : null;
}

export function TitleLink({ card, href, className }: { card: TimelineCard; href: string; className?: string }) {
  return (
    <Link href={href} scroll={false} title={card.title} className={cn("min-w-0 truncate font-medium underline-offset-4 hover:underline", card.done && "text-muted-foreground line-through", className)}>
      {card.title}
    </Link>
  );
}

export function ChangeDatesButton({ card, open }: { card: TimelineCard; open: (card: TimelineCard) => void }) {
  return (
    <Button type="button" variant="outline" size="xs" className="shrink-0" aria-label={`Change dates of ${card.title}`} onClick={() => open(card)}>
      Change dates
    </Button>
  );
}

const HANDLES_FROM = 20; // pixels at the narrowest: a shorter bar can be moved, not resized (use "Change dates" or the weeks zoom)

/** A part of a bar that can be picked up: the middle moves the task, an end changes one date. */
function Grip({ id, cardId, grab, disabled, className }: { id: string; cardId: string; grab: Grab; disabled: boolean; className: string }) {
  const { listeners, setNodeRef } = useDraggable({ id, data: { cardId, grab }, disabled });
  // Mouse and finger only: the keyboard way is "Change dates", so this is hidden from screen readers.
  return <span ref={setNodeRef} {...listeners} data-grab={grab} aria-hidden className={className} />;
}

export type Dragging = { cardId: string; grab: Grab; days: number };
export type RowProps = {
  card: TimelineCard;
  range: Range;
  /** The narrowest a day is drawn, in pixels. Days stretch to the width there is, so bars are placed in percent. */
  dayWidth: number;
  today: string;
  href: string;
  onChangeDates?: (card: TimelineCard) => void;
  /** Unique per group: a task with several people has a row under each. */
  rowKey: string;
  drag: Dragging | null;
  busy: boolean;
};

/** One task: its name, and its bar on the shown days. */
export function TimelineRow({ card, range, dayWidth, today, href, onChangeDates, rowKey, drag, busy }: RowProps) {
  // While it is being dragged the bar shows where it would land, in whole days. Dragged out of sight, it stays where it was.
  const saved = barFor(card, range);
  const bar = (drag?.cardId === card.id ? barFor(dragged(card, drag.grab, drag.days), range) : null) ?? saved;
  const movable = Boolean(onChangeDates);
  const grip = (grab: Grab, className: string) => <Grip id={`${rowKey}:${card.id}:${grab}`} cardId={card.id} grab={grab} disabled={busy} className={className} />;
  const resizable = movable && bar !== null && bar.length * dayWidth >= HANDLES_FROM;
  const overdue = !card.done && card.dueDate !== null && card.dueDate < today;
  return (
    <tr className="border-t">
      <th scope="row" className="sticky left-0 z-10 w-80 min-w-80 max-w-80 bg-card px-2 py-1 text-left font-normal">
        <span className="flex items-center gap-2">
          <TitleLink card={card} href={href} className="flex-1" />
          <Status card={card} today={today} />
          {onChangeDates ? <ChangeDatesButton card={card} open={onChangeDates} /> : null}
        </span>
      </th>
      <td className="relative h-9 w-full p-0" style={{ minWidth: range.days * dayWidth }}>
        {bar ? (
          <div
            data-bar
            data-title={card.title}
            data-offset={bar.offset}
            data-length={bar.length}
            className={cn("absolute top-2 flex h-5 items-stretch overflow-hidden", card.done ? "bg-muted-foreground" : overdue ? "bg-destructive" : "bg-primary", !bar.cutStart && "rounded-l-md", !bar.cutEnd && "rounded-r-md")}
            style={{ left: `${(bar.offset / range.days) * 100}%`, width: `${(bar.length / range.days) * 100}%`, minWidth: 8 }}
          >
            {resizable && !saved!.cutStart ? grip("start", "w-2 shrink-0 cursor-ew-resize touch-none bg-white/50") : null}
            {movable ? grip("move", "flex-1 cursor-grab touch-manipulation active:cursor-grabbing") : null}
            {resizable && !saved!.cutEnd ? grip("end", "w-2 shrink-0 cursor-ew-resize touch-none bg-white/50") : null}
            <span className="sr-only">
              {card.title}, {datesText(card)}
            </span>
          </div>
        ) : null}
      </td>
    </tr>
  );
}
