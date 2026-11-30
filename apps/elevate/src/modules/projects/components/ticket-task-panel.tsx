"use client";

import Link from "next/link";
import { useState } from "react";
import { FormDialog, useFormDialog } from "@/components/form-dialog";
import { SelectField, TextField } from "@/components/form-fields";
import { Button } from "@/components/ui/button";
import { CARD_TITLE_MAX, CARD_TITLE_MIN } from "../rules";
import type { TaskTarget, TicketTask } from "../ticket-link";
import { createCardFromTicket } from "../ticket-link-actions";
import { NO_PATIENT_DATA } from "./shared";
import { useRun } from "./use-run";

function CreateTaskForm({ ticketId, ticketRef, targets }: { ticketId: string; ticketRef: string; targets: TaskTarget[] }) {
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const [boardId, setBoardId] = useState(targets[0].id);
  const columns = targets.find((b) => b.id === boardId)?.columns ?? [];
  const [columnId, setColumnId] = useState("");
  const [title, setTitle] = useState(`Follow up ${ticketRef}`);
  const column = columns.some((c) => c.id === columnId) ? columnId : (columns[0]?.id ?? "");
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () => createCardFromTicket({ ticketId, boardId, columnId: column, title }),
          () => void dialog?.close(true),
        );
      }}
    >
      <SelectField id="task-board" label="Board" value={boardId} onChange={(e) => setBoardId(e.target.value)} required>
        {targets.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </SelectField>
      <SelectField id="task-column" label="Column" value={column} onChange={(e) => setColumnId(e.target.value)} required>
        {columns.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </SelectField>
      <TextField id="task-title" label="Task title" value={title} onChange={(e) => setTitle(e.target.value)} minLength={CARD_TITLE_MIN} maxLength={CARD_TITLE_MAX} required hint={`Nothing is copied from the ticket. ${NO_PATIENT_DATA}`} />
      <p className="text-xs text-muted-foreground">The person who sent the ticket never sees the task.</p>
      <Button type="submit" disabled={pending}>
        Create task
      </Button>
    </form>
  );
}

/** Beside a ticket's controls: its task, or the way to make one. Handlers only. */
export function TicketTaskPanel({ ticketId, ticketRef, task, targets }: { ticketId: string; ticketRef: string; task: TicketTask; targets: TaskTarget[] }) {
  if (!task && targets.length === 0) return null;
  return (
    <section aria-label="Project task" className="space-y-2 rounded-xl border bg-card p-4 text-sm">
      <h2 className="font-semibold">Project task</h2>
      {!task ? (
        <FormDialog label="Create task from ticket" title={`Create a task from ${ticketRef}`} variant="outline">
          <CreateTaskForm ticketId={ticketId} ticketRef={ticketRef} targets={targets} />
        </FormDialog>
      ) : "hidden" in task ? (
        <p className="text-muted-foreground">This ticket has a task on a board you are not on.</p>
      ) : (
        <p>
          <Link href={`/projects/${task.boardId}?card=${task.cardId}`} className="font-medium text-primary underline-offset-4 hover:underline">
            Open the task
          </Link>{" "}
          <span className="text-muted-foreground">
            on {task.boardName} · {task.done ? "done" : "not done"}
          </span>
        </p>
      )}
    </section>
  );
}
