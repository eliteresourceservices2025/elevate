import { ListTodo } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { Badge } from "@/components/ui/badge";
import { formatDateOnly } from "@/lib/time";
import type { MyTaskGroup } from "../card-queries";
import { DUE_GROUP_LABELS } from "../rules";
import { PriorityChip } from "./shared";

/** The tasks assigned to the signed-in person, grouped by when they are due. */
export function MyTasks({ groups }: { groups: MyTaskGroup[] }) {
  if (groups.length === 0) return <EmptyState icon={ListTodo} title="No tasks" description="Tasks someone assigns to you show here." />;
  return (
    <>
      {groups.map(({ group, tasks }) => (
        <section key={group} aria-label={DUE_GROUP_LABELS[group]} className="space-y-2">
          <h2 className={`text-lg font-semibold ${group === "overdue" ? "text-destructive" : ""}`}>{DUE_GROUP_LABELS[group]}</h2>
          <ul className="divide-y rounded-xl border bg-card">
            {tasks.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                <span className="min-w-0">
                  <Link href={`/tasks?card=${t.id}`} scroll={false} className="font-medium break-words text-primary underline-offset-4 hover:underline">
                    {t.title}
                  </Link>
                  {t.boardName ? <span className="block text-xs text-muted-foreground">{t.boardName}</span> : null}
                </span>
                <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {t.ticketRef ? (
                    <Badge variant="outline" className="font-mono">
                      {t.ticketRef}
                    </Badge>
                  ) : null}
                  <PriorityChip priority={t.priority} />
                  <span>{t.dueDate ? `Due ${formatDateOnly(t.dueDate)}` : "No due date"}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
