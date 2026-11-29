"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useFormDialog } from "@/components/form-dialog";
import { SelectField, TextField } from "@/components/form-fields";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatDateOnly } from "@/lib/time";
import { createBoard } from "../board-actions";
import { BOARD_DESCRIPTION_MAX, BOARD_NAME_MAX, BOARD_NAME_MIN } from "../rules";
import type { TemplateSummary } from "../template-queries";
import { dueFromOffset } from "../templates";
import { NO_PATIENT_DATA } from "./shared";
import { TemplateTasks } from "./template-tasks";
import { useRun } from "./use-run";

/** A blank board, or one filled from a template whose due dates are counted from the key date. */
export function NewBoardForm({ templates, today }: { templates: TemplateSummary[]; today: string }) {
  const router = useRouter();
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [keyDate, setKeyDate] = useState(today);
  const template = templates.find((t) => t.id === templateId);
  const dueOn = (offset: number | null) => {
    const day = keyDate ? dueFromOffset(keyDate, offset) : null;
    return day ? formatDateOnly(day) : offset === null ? "no date" : "";
  };
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () => createBoard({ name, description, template: template ? { id: template.id, keyDate } : undefined }),
          ({ id }) => {
            void dialog?.close(true);
            router.push(`/projects/${id}`);
          },
        );
      }}
    >
      <SelectField id="board-template" label="Start from" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
        <option value="">Blank board</option>
        {templates.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </SelectField>
      <TextField id="board-name" label="Board name" value={name} onChange={(e) => setName(e.target.value)} minLength={BOARD_NAME_MIN} maxLength={BOARD_NAME_MAX} required hint={NO_PATIENT_DATA} />
      <div className="space-y-1.5">
        <Label htmlFor="board-description">What is this board for?</Label>
        <Textarea id="board-description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={BOARD_DESCRIPTION_MAX} rows={3} />
      </div>
      {template ? (
        <>
          <TextField id="board-key-date" label={template.dateLabel} type="date" value={keyDate} onChange={(e) => setKeyDate(e.target.value)} required hint="Task due dates are counted from this day." />
          <TemplateTasks heading={`${template.tasks.length} ${template.tasks.length === 1 ? "task" : "tasks"}`} columns={template.columns} tasks={template.tasks} when={dueOn} />
        </>
      ) : null}
      <p className="text-xs text-muted-foreground">You are its owner. Only the people you add can see it.{template ? " Nobody is assigned to the tasks yet." : ""}</p>
      <Button type="submit" disabled={pending || Boolean(template && !keyDate)}>
        Create board
      </Button>
    </form>
  );
}
