import { CheckSquare, MessageSquare, Paperclip } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { formatDateOnly } from "@/lib/time";
import type { CardChip as Chip } from "../card-queries";
import { Initials, LabelChip, PriorityChip } from "./shared";

/** One card on the board. The title opens it; `handle` drags it and `footer` holds the "Move to" menu. */
export function CardChipView({ card, href, handle, footer }: { card: Chip; href: string; handle?: ReactNode; footer?: ReactNode }) {
  return (
    <div className="space-y-2 rounded-lg border bg-card p-2.5 text-sm shadow-sm">
      <div className="flex items-start justify-between gap-1">
        <Link href={href} scroll={false} className="font-medium underline-offset-4 hover:underline">
          {card.title}
        </Link>
        {handle}
      </div>
      {card.labels.length > 0 || card.priority !== "normal" || card.ticketRef ? (
        <div className="flex flex-wrap gap-1">
          <PriorityChip priority={card.priority} />
          {card.ticketRef ? (
            <Badge variant="outline" className="font-mono">
              {card.ticketRef}
            </Badge>
          ) : null}
          {card.labels.map((l) => (
            <LabelChip key={l.id} name={l.name} tone={l.tone} />
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="flex flex-wrap items-center gap-2">
          {card.dueDate ? <span>Due {formatDateOnly(card.dueDate)}</span> : null}
          {card.items.total > 0 ? (
            <span className="flex items-center gap-1" title="Checklist items done">
              <CheckSquare className="size-3.5" aria-hidden />
              {card.items.done}/{card.items.total}
              <span className="sr-only"> checklist items done</span>
            </span>
          ) : null}
          {card.comments > 0 ? (
            <span className="flex items-center gap-1">
              <MessageSquare className="size-3.5" aria-hidden />
              {card.comments}
              <span className="sr-only"> comments</span>
            </span>
          ) : null}
          {card.files > 0 ? (
            <span className="flex items-center gap-1">
              <Paperclip className="size-3.5" aria-hidden />
              {card.files}
              <span className="sr-only"> files</span>
            </span>
          ) : null}
        </span>
        <Initials people={card.assignees} />
      </div>
      {footer}
    </div>
  );
}
