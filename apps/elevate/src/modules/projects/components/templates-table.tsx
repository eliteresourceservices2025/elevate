"use client";

import { useState } from "react";
import { ClientPager, usePaged } from "@/components/client-pager";
import { useConfirm } from "@/components/confirm-dialog";
import { FormDialog, useFormDialog } from "@/components/form-dialog";
import { TextField } from "@/components/form-fields";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TEMPLATE_DATE_LABEL_MAX, TEMPLATE_DESCRIPTION_MAX, TEMPLATE_NAME_MAX, TEMPLATE_NAME_MIN } from "../rules";
import { archiveTemplate, restoreTemplate, updateTemplate } from "../template-actions";
import type { TemplateSummary } from "../template-queries";
import { offsetLabel } from "../templates";
import { TemplateTasks } from "./template-tasks";
import { useRun } from "./use-run";

function EditForm({ template }: { template: TemplateSummary }) {
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const [name, setName] = useState(template.name);
  const [description, setDescription] = useState(template.description);
  const [dateLabel, setDateLabel] = useState(template.dateLabel);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => updateTemplate({ templateId: template.id, name, description, dateLabel }), () => void dialog?.close(true));
      }}
    >
      <TextField id={`name-${template.id}`} label="Template name" value={name} onChange={(e) => setName(e.target.value)} minLength={TEMPLATE_NAME_MIN} maxLength={TEMPLATE_NAME_MAX} required />
      <TextField id={`description-${template.id}`} label="What is it for?" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={TEMPLATE_DESCRIPTION_MAX} />
      <TextField id={`date-${template.id}`} label="What to call the key date" value={dateLabel} onChange={(e) => setDateLabel(e.target.value)} maxLength={TEMPLATE_DATE_LABEL_MAX} required />
      <Button type="submit" disabled={pending}>
        Save changes
      </Button>
    </form>
  );
}

function ViewButton({ template }: { template: TemplateSummary }) {
  return (
    <FormDialog label="View" title={template.name} description={`Dates are counted from: ${template.dateLabel}`} variant="outline" triggerSize="sm">
      <TemplateTasks heading={`${template.tasks.length} ${template.tasks.length === 1 ? "task" : "tasks"}`} columns={template.columns} tasks={template.tasks} when={offsetLabel} showChecklist />
    </FormDialog>
  );
}

function Actions({ template }: { template: TemplateSummary }) {
  const { run, pending } = useRun();
  const confirm = useConfirm();
  const templateId = template.id;
  return (
    <div className="flex flex-wrap gap-2">
      {template.readable ? <ViewButton template={template} /> : null}
      {template.archived ? (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => restoreTemplate({ templateId }))}>
          Restore
        </Button>
      ) : (
        <>
          <FormDialog label="Edit" title={`Edit ${template.name}`} variant="outline" triggerSize="sm">
            <EditForm template={template} />
          </FormDialog>
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={async () => {
              if (await confirm({ title: `Archive ${template.name}?`, description: "It can no longer start a board. Boards already made from it do not change, and it can be restored.", confirmLabel: "Archive template" })) run(() => archiveTemplate({ templateId }));
            }}
          >
            Archive
          </Button>
        </>
      )}
    </div>
  );
}

/** Saved templates can be renamed, archived and restored; the built-in ones can only be viewed. */
export function TemplatesTable({ templates, label }: { templates: TemplateSummary[]; label: string }) {
  const page = usePaged(templates, label);
  const builtin = templates.every((t) => t.builtin);
  return (
    <div className="space-y-3">
      <Table stack>
        <TableHeader>
          <TableRow>
            <TableHead>Template</TableHead>
            <TableHead>What it is for</TableHead>
            <TableHead>Tasks</TableHead>
            <TableHead>Key date</TableHead>
            <TableHead>Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {page.rows.map((t) => (
            <TableRow key={t.id}>
              <TableCell className="font-medium">{t.name}</TableCell>
              <TableCell label="What it is for">{t.description}</TableCell>
              <TableCell label="Tasks">{t.readable ? t.tasks.length : "Cannot be read"}</TableCell>
              <TableCell label="Key date">{t.dateLabel}</TableCell>
              <TableCell label="Actions">{builtin ? <ViewButton template={t} /> : <Actions template={t} />}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <ClientPager info={page.info} onPage={page.setPage} onSize={page.setPageSize} label={label} />
    </div>
  );
}
