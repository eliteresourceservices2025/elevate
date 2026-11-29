"use client";

import { useState } from "react";
import { FormDialog, useFormDialog } from "@/components/form-dialog";
import { TextField } from "@/components/form-fields";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { TimelineCard } from "../card-queries";
import { orderedDates, type Dates } from "../timeline";

type Save = (card: TimelineCard, change: Partial<Dates>) => void;

function DatesForm({ card, save }: { card: TimelineCard; save: Save }) {
  const dialog = useFormDialog();
  const [start, setStart] = useState(card.startDate ?? "");
  const [due, setDue] = useState(card.dueDate ?? "");
  const [problem, setProblem] = useState("");
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        // Only what was changed is sent, so moving one date past the other moves the other.
        const change: Partial<Dates> = {};
        if (start !== (card.startDate ?? "")) change.startDate = start || null;
        if (due !== (card.dueDate ?? "")) change.dueDate = due || null;
        const dates = orderedDates(card, change);
        if (!dates.ok) return setProblem(dates.error);
        void dialog?.close(true);
        if (Object.keys(change).length > 0) save(card, change);
      }}
    >
      <TextField id="timeline-start" label="Start date" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
      <TextField id="timeline-due" label="Due date" type="date" value={due} onChange={(e) => setDue(e.target.value)} hint="Moving one date past the other moves the other to the same day." />
      {problem ? <Alert variant="destructive">{problem}</Alert> : null}
      <Button type="submit">Save dates</Button>
    </form>
  );
}

/** The keyboard and screen-reader way to move or resize a bar. */
export function ChangeDatesDialog({ card, save, close }: { card: TimelineCard | null; save: Save; close: () => void }) {
  return (
    <FormDialog label="Change dates" title="Change dates" description={card?.title} hideTrigger open={card !== null} onOpenChange={(open) => (open ? null : close())}>
      {card ? <DatesForm key={card.id} card={card} save={save} /> : null}
    </FormDialog>
  );
}
