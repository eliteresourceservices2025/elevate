// The columns and starter tasks of a template, as shown before a board is made or a template saved. No state.

/** `checklist` is the words (saving, viewing); New board only gets `checklistItems`, the count. */
type Task = { title: string; dueOffsetDays: number | null; checklist?: string[]; checklistItems?: number };
const itemsIn = (task: Task) => task.checklistItems ?? task.checklist?.length ?? 0;

/** `when` says when a task is due: a date (new board) or days from the key date (saving a template). */
export function TemplateTasks({ heading, columns, tasks, when, showChecklist = false }: { heading: string; columns: string[]; tasks: Task[]; when: (offset: number | null) => string; showChecklist?: boolean }) {
  return (
    <div className="space-y-1.5 rounded-lg border bg-muted/30 p-3 text-sm">
      <p>
        <span className="font-medium">Columns:</span> {columns.join(", ")}
      </p>
      <p className="font-medium">{heading}</p>
      <ul className="max-h-60 space-y-1 overflow-y-auto" tabIndex={0} aria-label="Starter tasks">
        {tasks.map((task, i) => (
          <li key={i}>
            <div className="flex justify-between gap-3">
              <span>
                {task.title}
                {!showChecklist && itemsIn(task) > 0 ? <span className="text-muted-foreground"> ({itemsIn(task)} checklist {itemsIn(task) === 1 ? "item" : "items"})</span> : null}
              </span>
              <span className="shrink-0 text-muted-foreground">{when(task.dueOffsetDays)}</span>
            </div>
            {showChecklist && task.checklist && task.checklist.length > 0 ? <p className="pl-4 text-xs text-muted-foreground">Checklist: {task.checklist.join("; ")}</p> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
