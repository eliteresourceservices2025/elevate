"use client";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatDateOnly, formatInZone } from "@/lib/time";
import { cn } from "@/lib/utils";
import { MINUTE, formatDuration } from "../clock";
import type { DayActual } from "../queries";

/** The recorded clicks behind a day's timesheet times, opened on request. */
export function ActualTimes({ date, actual, zone, className }: { date: string; actual: DayActual; zone: string; className?: string }) {
  const time = (ms: number) => formatInZone(ms, zone, "h:mm a");
  return (
    <Popover>
      <PopoverTrigger className={cn("rounded text-xs font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring", className)} aria-label={`Actual times, ${formatDateOnly(date)}`}>
        Actual
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 gap-1">
        <p className="font-medium">{formatDateOnly(date)}</p>
        <p>
          Clocked in {time(actual.firstIn)}
          {actual.lastOut ? `, out ${time(actual.lastOut)}` : ""}
        </p>
        <p className="text-muted-foreground">
          Recorded {formatDuration(actual.workedMinutes * MINUTE)}
          {actual.graceMinutes ? ` · ${actual.graceMinutes} min grace` : ""}
        </p>
      </PopoverContent>
    </Popover>
  );
}
