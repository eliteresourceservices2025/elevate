import { SquareKanban } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { Badge } from "@/components/ui/badge";
import type { BoardSummary } from "../board-queries";
import { Initials, ROLE_NAMES } from "./shared";

/** The boards this person is on, one card each. */
export function BoardGrid({ boards, archived }: { boards: BoardSummary[]; archived: boolean }) {
  if (boards.length === 0) {
    return <EmptyState icon={SquareKanban} title={archived ? "No archived boards" : "No boards yet"} description={archived ? "Boards you archive show here." : "Make a board, or ask a board's owner to add you."} />;
  }
  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {boards.map((b) => (
        <li key={b.id} className="relative flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-sm focus-within:ring-2 focus-within:ring-ring hover:shadow-md">
          <div className="flex items-start justify-between gap-2">
            <h2 className="text-lg font-semibold">
              {/* The link covers the whole card */}
              <Link href={`/projects/${b.id}`} className="outline-none after:absolute after:inset-0">
                {b.name}
              </Link>
            </h2>
            <Badge variant="secondary">{ROLE_NAMES[b.role]}</Badge>
          </div>
          {b.description ? <p className="line-clamp-2 text-sm text-muted-foreground">{b.description}</p> : null}
          <div className="mt-auto flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="flex gap-2">
              <span>{b.openCount} open</span>
              {b.overdueCount > 0 ? <span className="font-medium text-destructive">{b.overdueCount} overdue</span> : null}
            </span>
            <Initials people={b.members} />
          </div>
        </li>
      ))}
    </ul>
  );
}
