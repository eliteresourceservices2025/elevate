"use client";

import { useDraggable } from "@dnd-kit/core";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { memo } from "react";
import { Button } from "@/components/ui/button";
import { formatDateOnly } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { TimelineCard } from "../card-queries";
import { barFor, dragged, type Dates, type Dragging, type Grab, type Range } from "../timeline";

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
  /** This row's drag, or null: another task's drag must not redraw this one. */
  drag: Dragging | null;
  busy: boolean;
  /** Today's place in the shown days, or null when it is not shown. */
  todayOffset: number | null;
};

/** One task: its name, and its bar on the shown days. */
export const TimelineRow = memo(function TimelineRow({ card, range, dayWidth, today, href, onChangeDates, rowKey, drag, busy, todayOffset }: RowProps) {
  // While it is being dragged the bar shows where it would land, in whole days. Dragged out of sight, it stays where it was.
  const saved = barFor(card, range);
  const preview = drag ? dragged(card, drag.grab, drag.days) : null;
  const bar = (preview ? barFor(preview, range) : null) ?? saved;
  const movable = Boolean(onChangeDates);
  const grip = (grab: Grab, className: string) => <Grip id={`${rowKey}:${card.id}:${grab}`} cardId={card.id} grab={grab} disabled={busy} className={className} />;
  // Which ends can be pulled is decided by the saved bar: a handle that vanished while being dragged would lose the drag. A one-day
  // mark is moved by grabbing it, and only its right end stretches it.
  const resizable = movable && saved !== null && saved.length * dayWidth >= HANDLES_FROM;
  const startGrip = resizable && !saved!.cutStart && saved!.length > 1;
  const endGrip = resizable && !saved!.cutEnd;
  const percent = (days: number) => `${(days / range.days) * 100}%`;
  const overdue = !card.done && card.dueDate !== null && card.dueDate < today;
  return (
    <tr data-row={`${rowKey}:${card.id}`} className="border-t">
      <th scope="row" className="sticky left-0 z-10 w-80 min-w-80 max-w-80 bg-card px-2 py-1 text-left font-normal">
        <span className="flex items-center gap-2">
          <TitleLink card={card} href={href} className="flex-1" />
          {preview ? <span className="shrink-0 text-xs font-medium">{datesText(preview)}</span> : <Status card={card} today={today} />}
          {onChangeDates ? <ChangeDatesButton card={card} open={onChangeDates} /> : null}
        </span>
      </th>
      {/* A line at the start of every week, and one on today */}
      <td data-grid className="relative h-9 w-full p-0" style={{ minWidth: range.days * dayWidth, backgroundImage: "linear-gradient(to right, var(--border) 1px, transparent 1px)", backgroundSize: `${percent(7)} 100%` }}>
        {todayOffset !== null ? <span data-today-line aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-destructive" style={{ left: percent(todayOffset) }} /> : null}
        {bar ? (
          <div
            data-bar
            data-title={card.title}
            data-offset={bar.offset}
            data-length={bar.length}
            title={`${card.title}, ${datesText(card)}`}
            className={cn("absolute top-2 flex h-5 items-stretch overflow-hidden", card.done ? "bg-muted-foreground" : overdue ? "bg-destructive" : "bg-primary", !bar.cutStart && "rounded-l-md", !bar.cutEnd && "rounded-r-md")}
            style={{ left: percent(bar.offset), width: percent(bar.length), minWidth: 8 }}
          >
            {bar.cutStart ? <ChevronLeft data-continues="before" aria-hidden className="my-auto size-3 shrink-0 text-background" /> : null}
            {startGrip ? grip("start", "w-2 shrink-0 cursor-ew-resize touch-none bg-background/50") : null}
            {movable ? grip("move", "flex-1 cursor-grab touch-manipulation active:cursor-grabbing") : <span className="flex-1" />}
            {endGrip ? grip("end", "w-1.5 shrink-0 cursor-ew-resize touch-none bg-background/50") : null}
            {bar.cutEnd ? <ChevronRight data-continues="after" aria-hidden className="my-auto size-3 shrink-0 text-background" /> : null}
            <span className="sr-only">
              {card.title}, {datesText(card)}
            </span>
          </div>
        ) : null}
      </td>
    </tr>
  );
});
