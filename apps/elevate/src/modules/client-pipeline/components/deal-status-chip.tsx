"use client";

import { StickyNote } from "lucide-react";
import { StatusChip } from "@/components/status-chip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { STATUS_LABELS, STATUS_TONES, type DealStatus } from "../constants";

/**
 * A deal's status as a chip. "Waiting for contract" with a note opens the note on hover, keyboard focus or tap (a popover, not a
 * title attribute, so touch and screen readers get it too).
 */
export function DealStatusChip({ status, note }: { status: DealStatus; note?: string | null }) {
  const chip = <StatusChip tone={STATUS_TONES[status]}>{STATUS_LABELS[status]}</StatusChip>;
  if (status !== "waiting_for_contract" || !note) return chip;
  return (
    <Popover>
      <PopoverTrigger openOnHover delay={150} className="inline-flex items-center gap-1 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" aria-label={`${STATUS_LABELS[status]}. Show the note`}>
        {chip}
        <StickyNote className="size-3.5 text-muted-foreground" aria-hidden />
      </PopoverTrigger>
      <PopoverContent side="top" className="max-w-xs whitespace-pre-wrap text-sm">
        {note}
      </PopoverContent>
    </Popover>
  );
}
