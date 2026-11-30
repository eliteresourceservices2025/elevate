"use client";

import { useEffect, useState } from "react";
import { TextField } from "@/components/form-fields";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { TEMPLATE_DATE_LABEL_MAX, TEMPLATE_DESCRIPTION_MAX, TEMPLATE_NAME_MAX, TEMPLATE_NAME_MIN } from "../rules";
import { previewTemplateFromBoard, saveBoardAsTemplate, type TemplatePreview } from "../template-actions";
import { offsetLabel } from "../templates";
import { NO_PATIENT_DATA } from "./shared";
import { TemplateTasks } from "./template-tasks";
import { useRun } from "./use-run";

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/**
 * Saves this board as a template. What would be saved is shown first, because everyone who can make a board will read it; the button
 * waits for that preview. `version` changes when someone edits the board, so the preview is read again.
 */
export function SaveTemplate({ boardId, version, today }: { boardId: string; version: number; today: string }) {
  const { run, pending } = useRun();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [dateLabel, setDateLabel] = useState("Start date");
  const [keyDate, setKeyDate] = useState(today);
  const [shown, setShown] = useState<{ key: string; preview?: TemplatePreview; error?: string }>({ key: "" });
  const [savedAs, setSavedAs] = useState("");
  const wanted = `${keyDate}:${version}`;
  const current = shown.key === wanted ? shown : null;

  useEffect(() => {
    let stale = false;
    if (!keyDate) return;
    previewTemplateFromBoard({ boardId, keyDate })
      .then((result) => {
        if (!stale) setShown(result.ok ? { key: `${keyDate}:${version}`, preview: result.data } : { key: `${keyDate}:${version}`, error: result.error });
      })
      .catch(() => {
        if (!stale) setShown({ key: `${keyDate}:${version}`, error: "No connection. Try again." });
      });
    return () => {
      stale = true;
    };
  }, [boardId, keyDate, version]);

  const preview = current?.preview;
  const skipped = preview?.skippedTicketTasks ?? 0;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!preview) return;
        run(
          () => saveBoardAsTemplate({ boardId, name, description, dateLabel, keyDate, version: preview.version }),
          () => {
            setSavedAs(name.trim());
            setName("");
            setDescription("");
          },
        );
      }}
    >
      <TextField id="template-name" label="Template name" value={name} onChange={(e) => setName(e.target.value)} minLength={TEMPLATE_NAME_MIN} maxLength={TEMPLATE_NAME_MAX} required hint={NO_PATIENT_DATA} />
      <TextField id="template-description" label="What is it for?" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={TEMPLATE_DESCRIPTION_MAX} />
      <TextField id="template-date-label" label="What to call the key date" value={dateLabel} onChange={(e) => setDateLabel(e.target.value)} maxLength={TEMPLATE_DATE_LABEL_MAX} required />
      <TextField id="template-key-date" label="Key date on this board" type="date" value={keyDate} onChange={(e) => setKeyDate(e.target.value)} required />
      <Alert variant="warning">Everyone who can make a board will see these titles and checklist items. Remove names. {NO_PATIENT_DATA}</Alert>
      {current?.error ? <Alert variant="destructive">{current.error}</Alert> : null}
      {preview ? (
        <>
          <TemplateTasks heading={`Will be saved: ${count(preview.summary.columns.length, "column")}, ${count(preview.summary.tasks.length, "task")}`} columns={preview.summary.columns} tasks={preview.summary.tasks} when={offsetLabel} showChecklist />
          <p className="text-xs text-muted-foreground">
            Not saved: descriptions, comments, files, people, archived tasks{skipped > 0 ? `, and ${count(skipped, "task")} made from a support ticket` : " and tasks made from support tickets"}.
          </p>
        </>
      ) : keyDate && !current ? (
        <p className="text-sm text-muted-foreground" role="status">
          Reading the board...
        </p>
      ) : null}
      {savedAs ? (
        <p className="text-sm text-success" role="status">
          Saved &quot;{savedAs}&quot;.
        </p>
      ) : null}
      <Button type="submit" disabled={pending || !preview}>
        Save template
      </Button>
    </form>
  );
}
