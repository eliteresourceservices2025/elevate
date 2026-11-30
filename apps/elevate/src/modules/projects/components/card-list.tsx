import { ArrowDown, ArrowUp, SquareKanban } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PagerLinks } from "@/components/pager";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateOnly } from "@/lib/time";
import type { CardPage } from "../card-queries";
import { PRIORITY_LABELS } from "../rules";

const COLUMNS = [
  ["card", "Card"],
  ["column", "Column"],
  ["assigned", "Assigned"],
  ["due", "Due"],
  ["priority", "Priority"],
] as const;

/** The list view: every task of the board as a table, sorted by a header and paged. A row opens the same side panel. */
export function CardList({ boardId, page, sort }: { boardId: string; page: CardPage; sort: string }) {
  if (page.info.total === 0) return <EmptyState icon={SquareKanban} title="No tasks yet" description="Add a task on the Board tab." />;
  const base = `/projects/${boardId}?view=list`;
  const here = (extra: string) => `${base}&sort=${sort}&page=${page.info.page}&size=${page.info.pageSize}${extra}`;
  return (
    <div className="space-y-3">
      <Table stack>
        <TableHeader>
          <TableRow>
            {COLUMNS.map(([key, label]) => {
              const current = sort === key ? "ascending" : sort === `-${key}` ? "descending" : undefined;
              return (
                <TableHead key={key} aria-sort={current}>
                  <Link href={`${base}&sort=${current === "ascending" ? `-${key}` : key}`} className="inline-flex items-center gap-1 underline-offset-4 hover:underline">
                    {label}
                    {current === "ascending" ? <ArrowUp className="size-3" aria-hidden /> : current === "descending" ? <ArrowDown className="size-3" aria-hidden /> : null}
                  </Link>
                </TableHead>
              );
            })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {page.rows.map((r) => (
            <TableRow key={r.id}>
              <TableCell>
                <Link href={here(`&card=${r.id}`)} scroll={false} className="font-medium text-primary underline-offset-4 hover:underline">
                  {r.title}
                </Link>
              </TableCell>
              <TableCell label="Column">{r.columnName}</TableCell>
              <TableCell label="Assigned">{r.assignees.map((a) => a.name).join(", ") || "Nobody"}</TableCell>
              <TableCell label="Due">{r.dueDate ? formatDateOnly(r.dueDate) : "No date"}</TableCell>
              <TableCell label="Priority">{PRIORITY_LABELS[r.priority]}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <PagerLinks info={page.info} basePath={`/projects/${boardId}`} query={{ view: "list", sort }} label="tasks" />
    </div>
  );
}
