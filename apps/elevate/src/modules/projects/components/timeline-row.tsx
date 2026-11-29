"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { formatDateOnly } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { TimelineCard } from "../card-queries";
import { barFor, type Dates, type Range } from "../timeline";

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

export type RowProps = { card: TimelineCard; range: Range; dayWidth: number; today: string; href: string; onChangeDates?: (card: TimelineCard) => void };

/** One task: its name, and its bar on the shown days. */
export function TimelineRow({ card, range, dayWidth, today, href, onChangeDates }: RowProps) {
  const bar = barFor(card, range);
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
      <td className="relative h-9 p-0" style={{ width: range.days * dayWidth, minWidth: range.days * dayWidth }}>
        {bar ? (
          <div
            data-bar
            data-title={card.title}
            data-offset={bar.offset}
            data-length={bar.length}
            className={cn("absolute top-2 flex h-5 items-stretch overflow-hidden", card.done ? "bg-muted-foreground" : overdue ? "bg-destructive" : "bg-primary", !bar.cutStart && "rounded-l-md", !bar.cutEnd && "rounded-r-md")}
            style={{ left: bar.offset * dayWidth, width: Math.max(bar.length * dayWidth, 8) }}
          >
            <span className="sr-only">
              {card.title}, {datesText(card)}
            </span>
          </div>
        ) : null}
      </td>
    </tr>
  );
}
