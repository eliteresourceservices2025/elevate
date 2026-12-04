"use client";

import { CalendarClock } from "lucide-react";
import { useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatDateOnly } from "@/lib/time";
import { useRun } from "@/modules/recruiting/components/use-run";
import { setFollowUp } from "../actions";

/**
 * The follow-up date of one deal, set from the list without opening the client's page. Saves through setFollowUp (validated and
 * authorized again on the server); the reminder goes to whoever sets the date.
 */
export function FollowUpQuick({ dealId, label, date }: { dealId: string; label: string; date: string | null }) {
  const { run, pending } = useRun();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(date ?? "");
  const save = (next: string | null) =>
    run(() => setFollowUp({ dealId, nextFollowUpDate: next }), next ? "Follow-up date set. You get a reminder that day." : "Follow-up date cleared.", () => setOpen(false));

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setValue(date ?? "");
      }}
    >
      <PopoverTrigger
        className={buttonVariants({ variant: "outline", size: "sm", className: "gap-1 font-normal" })}
        aria-label={date ? `Follow-up date for ${label}: ${formatDateOnly(date)}. Change it` : `Set a follow-up date for ${label}`}
      >
        <CalendarClock className="size-3.5" aria-hidden />
        {date ? formatDateOnly(date) : "Set date"}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64">
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            save(value || null);
          }}
        >
          <Label htmlFor={`fuq-${dealId}`}>Next follow-up</Label>
          <Input id={`fuq-${dealId}`} type="date" value={value} onChange={(e) => setValue(e.target.value)} />
          <p className="text-xs text-muted-foreground">You get a reminder in ELEVATE that morning.</p>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={pending || !value || value === date}>
              Save date
            </Button>
            {date ? (
              <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => save(null)}>
                Clear
              </Button>
            ) : null}
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
