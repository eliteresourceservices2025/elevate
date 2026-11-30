"use client";

import { DndContext, PointerSensor, TouchSensor, useSensor, useSensors, type DragEndEvent, type DragMoveEvent } from "@dnd-kit/core";
import { format, parseISO } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { ClientPager, usePaged } from "@/components/client-pager";
import { EmptyState } from "@/components/empty-state";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { updateCard } from "../card-actions";
import type { TimelineCard, TimelineView as Timeline } from "../card-queries";
import { barFor, dragged, orderedDates, sameDrag, shiftFrom, ticks, type Dates, type Dragging, type Grab, type Range, type Zoom } from "../timeline";
import { ChangeDatesDialog } from "./change-dates";
import { NO_PATIENT_DATA } from "./shared";
import { ChangeDatesButton, Status, TimelineRow, TitleLink, datesText } from "./timeline-row";
import { useRun } from "./use-run";
import { useUnsaved } from "./use-unsaved";

const SHOWN = 25; // tasks per group before "Show more"
const DAY_WIDTH: Record<Zoom, number> = { weeks: 20, months: 3 }; // the narrowest, in pixels
export type GroupBy = "column" | "assignee";
type Group = { key: string; name: string; cards: TimelineCard[] };

/** "Show more" puts the new tasks above the button: focus goes to the first of them, so Tab carries on through the rest. */
function showMore(event: MouseEvent<HTMLElement>, grow: () => void, firstNew: string) {
  const list = event.currentTarget.closest("table, section");
  flushSync(grow);
  list?.querySelector<HTMLElement>(`[data-row="${firstNew}"] a`)?.focus();
}

/** By column in board order, or by person (a task with several shows under each) with "Nobody assigned" last. */
function grouped(cards: TimelineCard[], by: GroupBy, columns: Timeline["columns"]): Group[] {
  if (by === "column") return columns.map((c) => ({ key: c.id, name: c.name, cards: cards.filter((card) => card.columnId === c.id) })).filter((g) => g.cards.length > 0);
  const people = new Map(cards.flatMap((card) => card.assignees.map((a) => [a.userId, a.name] as const)));
  const named = [...people].sort((a, b) => a[1].localeCompare(b[1])).map(([userId, name]) => ({ key: userId, name, cards: cards.filter((card) => card.assignees.some((a) => a.userId === userId)) }));
  const nobody = cards.filter((card) => card.assignees.length === 0);
  return nobody.length > 0 ? [...named, { key: "nobody", name: "Nobody assigned", cards: nobody }] : named;
}

const titleOf = (range: Range, zoom: Zoom) =>
  zoom === "weeks" ? `${format(parseISO(range.first), "MMM d")} to ${format(parseISO(range.last), "MMM d, yyyy")}` : `${format(parseISO(range.first), "MMM yyyy")} to ${format(parseISO(range.last), "MMM yyyy")}`;

function GroupRows({ group, ...row }: { group: Group; range: Range; dayWidth: number; today: string; hrefOf: (card: TimelineCard) => string; onChangeDates?: (card: TimelineCard) => void; drag: Dragging | null; busy: boolean; todayOffset: number | null }) {
  const [limit, setLimit] = useState(SHOWN);
  const { hrefOf, ...rest } = row;
  return (
    <>
      <tr className="border-t bg-muted/40">
        <th scope="rowgroup" role="rowheader" className="sticky left-0 z-10 bg-muted px-2 py-1 text-left text-xs font-bold">
          {group.name}
        </th>
        <td />
      </tr>
      {group.cards.slice(0, limit).map((card) => (
        <TimelineRow key={card.id} rowKey={group.key} card={card} href={hrefOf(card)} {...rest} drag={rest.drag?.cardId === card.id ? rest.drag : null} />
      ))}
      {group.cards.length > limit ? (
        <tr className="border-t">
          <td className="sticky left-0 bg-card px-2 py-1" colSpan={2}>
            <Button type="button" variant="outline" size="sm" onClick={(e) => showMore(e, () => setLimit(limit + SHOWN), `${group.key}:${group.cards[limit]!.id}`)}>
              Show more ({group.cards.length - limit} left)
            </Button>
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** A group on a phone: each task with its dates in words. */
function PhoneGroup({ group, today, hrefOf, onChangeDates }: { group: Group; today: string; hrefOf: (card: TimelineCard) => string; onChangeDates?: (card: TimelineCard) => void }) {
  const [limit, setLimit] = useState(SHOWN);
  return (
    <section aria-label={group.name} className="space-y-1.5">
      <h3 className="text-sm font-semibold text-muted-foreground">{group.name}</h3>
      <ul className="space-y-2">
        {group.cards.slice(0, limit).map((card) => (
          <li key={card.id} data-row={`${group.key}:${card.id}`} className="space-y-1 rounded-md border bg-card p-2 text-sm">
            <TitleLink card={card} href={hrefOf(card)} className="block" />
            <p className="flex flex-wrap gap-2 text-muted-foreground">
              <span>{datesText(card)}</span>
              <Status card={card} today={today} />
            </p>
            {onChangeDates ? <ChangeDatesButton card={card} open={onChangeDates} /> : null}
          </li>
        ))}
      </ul>
      {group.cards.length > limit ? (
        <Button type="button" variant="outline" size="sm" onClick={(e) => showMore(e, () => setLimit(limit + SHOWN), `${group.key}:${group.cards[limit]!.id}`)}>
          Show more ({group.cards.length - limit} left)
        </Button>
      ) : null}
    </section>
  );
}

function Undated({ cards, hrefOf, onChangeDates, resetKey }: { cards: TimelineCard[]; hrefOf: (card: TimelineCard) => string; onChangeDates?: (card: TimelineCard) => void; resetKey: string }) {
  const page = usePaged(cards, resetKey);
  if (cards.length === 0) return null;
  return (
    <section aria-label={`No dates, ${cards.length} ${cards.length === 1 ? "task" : "tasks"}`} className="space-y-2 rounded-xl border bg-muted/30 p-3">
      <h3 className="text-sm font-semibold">No dates ({cards.length})</h3>
      <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {page.rows.map((card) => (
          <li key={card.id} className="flex items-center justify-between gap-2 rounded-md border bg-card p-2 text-sm">
            <TitleLink card={card} href={hrefOf(card)} />
            {onChangeDates ? <ChangeDatesButton card={card} open={onChangeDates} /> : null}
          </li>
        ))}
      </ul>
      <ClientPager info={page.info} onPage={page.setPage} onSize={page.setPageSize} label="tasks" />
    </section>
  );
}

/**
 * The tasks of a board as bars from their start date to their due date. A phone shows a list by group instead. Every change goes through
 * updateCard; what is not saved goes back.
 */
export function TimelineView({ boardId, view, group, canEdit }: { boardId: string; view: Timeline; group: GroupBy; canEdit: boolean }) {
  const router = useRouter();
  const { run, pending } = useRun();
  // A change shows at once and stays until the page's data has it, even if the data is read again while it is saving.
  const unsaved = useUnsaved<Dates>(view);
  const cards = [...view.dated, ...view.undated].map(unsaved.shown);
  /** A task whose new dates fall outside the shown weeks, so that it does not just vanish. */
  const [gone, setGone] = useState<{ title: string; dates: Dates; first: string } | null>(null);
  const [changing, setChanging] = useState<TimelineCard | null>(null);
  const [drag, setDrag] = useState<Dragging | null>(null);
  // The context below does not auto-scroll: a drag is measured in pixels, and a page scrolling by itself would change the days.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }));

  // The same object between draws, so a row is only redrawn when it changes
  const range: Range = useMemo(() => ({ first: view.first, last: view.last, days: view.days }), [view.first, view.last, view.days]);
  const dayWidth = DAY_WIDTH[view.zoom];
  const width = view.days * dayWidth;
  const track = useRef<HTMLTableCellElement>(null);
  const percent = (days: number) => `${(days / view.days) * 100}%`;
  const address = (change: Partial<{ zoom: Zoom; from: string | null; group: GroupBy }>) => {
    const next = { zoom: view.zoom, from: view.first as string | null, group, ...change };
    return `/projects/${boardId}?view=timeline&zoom=${next.zoom}${next.from ? `&from=${next.from}` : ""}&group=${next.group}`;
  };
  const hrefOf = (card: TimelineCard) => `${address({})}&card=${card.id}`;
  const dated = cards.filter((c) => barFor(c, range) !== null);
  const undated = cards.filter((c) => !c.startDate && !c.dueDate && !c.done);
  const groups = grouped(dated, group, view.columns);
  const onChangeDates = canEdit ? setChanging : undefined;
  const todayOffset = view.today >= view.first && view.today <= view.last ? barFor({ startDate: null, dueDate: view.today }, range)!.offset : null;

  const save = (card: TimelineCard, change: Partial<Dates>) => {
    const dates = orderedDates(card, change);
    if (!dates.ok) return;
    const next = { startDate: dates.startDate, dueDate: dates.dueDate };
    unsaved.start(card.id, next);
    setGone((next.startDate || next.dueDate) && !barFor(next, range) ? { title: card.title, dates: next, first: view.first } : null);
    run(
      () => updateCard({ cardId: card.id, ...change }),
      () => unsaved.stored(card.id),
      () => {
        unsaved.drop(card.id);
        setGone(null);
      },
    );
  };

  /** The drag in whole days. */
  const dragOf = ({ active, delta }: DragMoveEvent | DragEndEvent): Dragging => {
    const { cardId, grab } = active.data.current as { cardId: string; grab: Grab };
    // A day is as wide as the days are drawn right now.
    const drawn = (track.current?.getBoundingClientRect().width ?? width) / view.days;
    return { cardId, grab, days: Math.round(delta.x / drawn) };
  };
  // Set only when the drag reaches another day, so the table is not redrawn for every pixel
  const onDragMove = (event: DragMoveEvent) => {
    const next = dragOf(event);
    setDrag((now) => (sameDrag(now, next) ? now : next));
  };
  const onDragEnd = (event: DragEndEvent) => {
    setDrag(null);
    const { cardId, grab, days } = dragOf(event);
    const card = cards.find((c) => c.id === cardId);
    if (!card || days === 0) return;
    const next = dragged(card, grab, days);
    const change: Partial<Dates> = {};
    if (next.startDate !== card.startDate) change.startDate = next.startDate;
    if (next.dueDate !== card.dueDate) change.dueDate = next.dueDate;
    if (Object.keys(change).length > 0) save(card, change);
  };

  // Busy while a change is being saved: bars cannot be dragged again until it is.
  return (
    <div className="space-y-3" role="group" aria-label="Timeline" aria-busy={pending}>
      <div className="flex flex-wrap items-center gap-2">
        <Link href={address({ from: shiftFrom(view.first, view.zoom, -1) })} aria-label="Earlier" className={buttonVariants({ variant: "outline", size: "icon" })}>
          <ChevronLeft aria-hidden />
        </Link>
        <Link href={address({ from: shiftFrom(view.first, view.zoom, 1) })} aria-label="Later" className={buttonVariants({ variant: "outline", size: "icon" })}>
          <ChevronRight aria-hidden />
        </Link>
        <Link href={address({ from: null })} className={buttonVariants({ variant: "outline" })}>
          Today
        </Link>
        <h2 className="text-lg font-semibold">{titleOf(range, view.zoom)}</h2>
        <div className="flex flex-wrap items-center gap-2 md:ml-auto">
          {(["weeks", "months"] as const).map((zoom) => (
            <Link key={zoom} href={address({ zoom })} aria-current={zoom === view.zoom ? "true" : undefined} className={buttonVariants({ variant: zoom === view.zoom ? "default" : "outline" })}>
              {zoom === "weeks" ? "Weeks" : "Months"}
            </Link>
          ))}
          <Label htmlFor="timeline-group">Group by</Label>
          <div className="w-36">
            <NativeSelect id="timeline-group" value={group} onChange={(e) => router.push(address({ group: e.target.value === "assignee" ? "assignee" : "column" }))}>
              <option value="column">Column</option>
              <option value="assignee">Assignee</option>
            </NativeSelect>
          </div>
        </div>
      </div>
      {gone && gone.first === view.first ? (
        <p role="status" className="rounded-md border bg-muted/50 px-3 py-2 text-sm">
          {gone.title} is now on {datesText(gone.dates)}, outside the weeks shown.{" "}
          <Link href={address({ from: gone.dates.dueDate ?? gone.dates.startDate })} className="font-medium text-primary underline underline-offset-4" onClick={() => setGone(null)}>
            Show it
          </Link>
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {canEdit ? <span className="hidden md:inline">Drag a bar to move a task, or an end to change one date. &quot;Change dates&quot; does the same from the keyboard. </span> : null}
        {canEdit ? NO_PATIENT_DATA : null}
      </p>

      {groups.length === 0 ? <EmptyState title="No tasks in these dates" description="Use the arrows or Today, or give a task its dates." /> : null}
      {groups.length > 0 ? (
        <DndContext id="timeline" sensors={sensors} autoScroll={false} onDragMove={onDragMove} onDragEnd={onDragEnd} onDragCancel={() => setDrag(null)}>
        <div className="hidden overflow-x-auto rounded-xl border bg-card md:block">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">Timeline, {titleOf(range, view.zoom)}</caption>
            <thead>
              <tr className="bg-muted/50 text-xs">
                <th scope="col" className="sticky left-0 z-10 w-80 min-w-80 bg-muted px-2 py-1 text-left font-semibold">
                  Task
                </th>
                <th ref={track} scope="col" className="relative h-7 w-full p-0 font-semibold" style={{ minWidth: width }}>
                  <span className="sr-only">Dates</span>
                  {ticks(range, view.zoom).map((tick) => (
                    <span key={tick.offset} aria-hidden className="absolute top-1 border-l pl-1 whitespace-nowrap" style={{ left: percent(tick.offset) }}>
                      {tick.label}
                    </span>
                  ))}
                  {todayOffset !== null ? <span aria-hidden className="absolute inset-y-0 w-px bg-destructive" style={{ left: percent(todayOffset) }} /> : null}
                </th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <GroupRows key={`${group}:${g.key}`} group={g} range={range} dayWidth={dayWidth} today={view.today} hrefOf={hrefOf} onChangeDates={onChangeDates} drag={drag} busy={pending} todayOffset={todayOffset} />
              ))}
            </tbody>
          </table>
        </div>
        </DndContext>
      ) : null}

      {groups.length > 0 ? (
        <div className="space-y-3 md:hidden">
          {groups.map((g) => (
            <PhoneGroup key={`${group}:${g.key}`} group={g} today={view.today} hrefOf={hrefOf} onChangeDates={onChangeDates} />
          ))}
        </div>
      ) : null}

      <Undated cards={undated} resetKey={view.first} hrefOf={hrefOf} onChangeDates={onChangeDates} />
      <ChangeDatesDialog card={changing} save={save} close={() => setChanging(null)} />
    </div>
  );
}
