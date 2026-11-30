"use client";

import { useState } from "react";
import { FormDialog, useFormDialog } from "@/components/form-dialog";
import { TextField } from "@/components/form-fields";
import { Button } from "@/components/ui/button";
import type { CalendarCard } from "../card-queries";

type Save = (card: CalendarCard, dueDate: string | null) => void;

function DateForm({ card, save }: { card: CalendarCard; save: Save }) {
  const dialog = useFormDialog();
  const [day, setDay] = useState(card.dueDate ?? "");
  const done = (dueDate: string | null) => {
    void dialog?.close(true);
    save(card, dueDate);
  };
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (day) done(day);
      }}
    >
      <TextField id="calendar-due" label="Due date" type="date" value={day} onChange={(e) => setDay(e.target.value)} required />
      <div className="flex flex-wrap gap-2">
        <Button type="submit">Save date</Button>
        {card.dueDate ? (
          <Button type="button" variant="outline" onClick={() => done(null)}>
            Remove date
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** The keyboard and screen-reader way to move a task on the calendar (dragging is for a mouse or a finger). */
export function ChangeDateDialog({ card, save, close }: { card: CalendarCard | null; save: Save; close: () => void }) {
  return (
    <FormDialog label="Change date" title="Change date" description={card?.title} hideTrigger open={card !== null} onOpenChange={(open) => (open ? null : close())}>
      {card ? <DateForm key={card.id} card={card} save={save} /> : null}
    </FormDialog>
  );
}
