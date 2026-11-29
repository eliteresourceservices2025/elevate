"use client";

import { DndContext, DragOverlay, PointerSensor, TouchSensor, pointerWithin, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { format, parseISO } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { ClientPager, usePaged } from "@/components/client-pager";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { monthGrid, shiftMonth } from "../calendar";
import { updateCard } from "../card-actions";
import type { CalendarCard, CalendarView as Calendar } from "../card-queries";
import { CalendarTask, DraggableTask } from "./calendar-task";
import { ChangeDateDialog } from "./change-date";
import { NO_PATIENT_DATA } from "./shared";
import { useRun } from "./use-run";

const SHOWN = 3; // tasks per day before "+N more"
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
// A day is a plain date: formatting it never goes through a time zone.
const fullDay = (day: string) => format(parseISO(day), "EEEE, MMMM d, yyyy");

// The grid and dragging belong to the wider layout (Tailwind's md); a phone has nowhere to drop a task.
const WIDE = "(min-width: 48rem)";
const useWide = () =>
  useSyncExternalStore(
    (changed) => {
      const query = window.matchMedia(WIDE);
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => window.matchMedia(WIDE).matches,
    () => true,
  );

type Shared = { today: string; hrefOf: (card: CalendarCard) => string; onChangeDate?: (card: CalendarCard) => void; pending: boolean };

function Day({ day, inMonth, cards, today, hrefOf, onChangeDate, pending }: Shared & { day: string; inMonth: boolean; cards: CalendarCard[] }) {
  const { setNodeRef, isOver } = useDroppable({ id: day, disabled: !onChangeDate });
  const [open, setOpen] = useState(false);
  const shown = open ? cards : cards.slice(0, SHOWN);
  const list = useRef<HTMLUListElement>(null);
  // The extra tasks appear above the button, so focus goes to the first of them and Tab carries on through the rest.
  const toggle = () => {
    flushSync(() => setOpen(!open));
    if (!open) list.current?.querySelectorAll("a")[SHOWN]?.focus();
  };
  return (
    <td ref={setNodeRef} aria-label={fullDay(day)} className={cn("h-28 space-y-1 border p-1 align-top", !inMonth && "bg-muted/40", isOver && "ring-2 ring-primary ring-inset")}>
      <div className={cn("text-xs", day === today ? "font-bold text-primary" : "text-muted-foreground")}>
        <span aria-hidden>
          {Number(day.slice(8))}
          {day === today ? " Today" : ""}
        </span>
        {/* Many screen readers skip a cell's aria-label, so the full date is also text in the cell */}
        <span className="sr-only">
          {fullDay(day)}
          {day === today ? ", today" : ""}
        </span>
      </div>
      <ul ref={list} className="space-y-1">
        {shown.map((card) => (
          <DraggableTask key={card.id} card={card} compact today={today} href={hrefOf(card)} onChangeDate={onChangeDate} disabled={pending} />
        ))}
      </ul>
      {cards.length > SHOWN ? (
        <Button type="button" variant="link" size="xs" className="px-0" aria-expanded={open} aria-label={`${open ? "Show fewer" : `+${cards.length - SHOWN} more`} on ${fullDay(day)}`} onClick={toggle}>
          {open ? "Show fewer" : `+${cards.length - SHOWN} more`}
        </Button>
      ) : null}
    </td>
  );
}

function Undated({ cards, today, hrefOf, onChangeDate, pending, resetKey }: Shared & { cards: CalendarCard[]; resetKey: string }) {
  const page = usePaged(cards, resetKey);
  const wide = useWide();
  if (cards.length === 0) return null;
  return (
    <section aria-label={`No due date, ${cards.length} ${cards.length === 1 ? "task" : "tasks"}`} className="space-y-2 rounded-xl border bg-muted/30 p-3">
      <h3 className="text-sm font-semibold">No due date ({cards.length})</h3>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {page.rows.map((card) => (
          <DraggableTask key={card.id} card={card} today={today} href={hrefOf(card)} onChangeDate={onChangeDate} disabled={pending} fixed={!wide} />
        ))}
      </ul>
      <ClientPager info={page.info} onPage={page.setPage} onSize={page.setPageSize} label="tasks" />
    </section>
  );
}

/**
 * A month of a board by due date. Drag a task to another day with a mouse or a finger, or use its "Change date" button. A phone shows
 * a list of the days that have tasks instead of the grid.
 */
export function CalendarView({ boardId, view, canEdit }: { boardId: string; view: Calendar; canEdit: boolean }) {
  const { run, pending } = useRun();
  const [cards, setCards] = useState(() => [...view.dated, ...view.undated]);
  const [seen, setSeen] = useState(view);
  // Whatever the server says wins when the page's data changes; between, a move shows at once.
  if (view !== seen) {
    setSeen(view);
    setCards([...view.dated, ...view.undated]);
  }
  const [active, setActive] = useState<CalendarCard | null>(null);
  const [changing, setChanging] = useState<CalendarCard | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }));

  const base = `/projects/${boardId}?view=calendar`;
  const hrefOf = (card: CalendarCard) => `${base}&month=${view.month}&card=${card.id}`;
  const on = (day: string) => cards.filter((c) => c.dueDate === day);
  const undated = cards.filter((c) => c.dueDate === null && !c.done);
  const weeks = monthGrid(view.month);
  const daysWithTasks = weeks.flat().filter((day) => day.startsWith(view.month) && on(day).length > 0);
  const title = format(parseISO(`${view.month}-01`), "MMMM yyyy");

  const move = (card: CalendarCard, dueDate: string | null) => {
    if (dueDate === card.dueDate) return;
    setCards((now) => now.map((c) => (c.id === card.id ? { ...c, dueDate } : c)));
    // Not saved (refused, or the connection dropped): the task goes back to its day.
    run(
      () => updateCard({ cardId: card.id, dueDate }),
      undefined,
      () => setCards((now) => now.map((c) => (c.id === card.id ? { ...c, dueDate: card.dueDate } : c))),
    );
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setActive(null);
    const card = cards.find((c) => c.id === active.id);
    if (card && over) move(card, String(over.id));
  };
  const shared: Shared = { today: view.today, hrefOf, onChangeDate: canEdit ? setChanging : undefined, pending };

  // Busy while a change is being saved: tasks cannot be dragged again until it is.
  return (
    <div className="space-y-3" role="group" aria-label="Calendar" aria-busy={pending}>
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`${base}&month=${shiftMonth(view.month, -1)}`} aria-label="Previous month" className={buttonVariants({ variant: "outline", size: "icon" })}>
          <ChevronLeft aria-hidden />
        </Link>
        <Link href={`${base}&month=${shiftMonth(view.month, 1)}`} aria-label="Next month" className={buttonVariants({ variant: "outline", size: "icon" })}>
          <ChevronRight aria-hidden />
        </Link>
        <Link href={base} className={buttonVariants({ variant: "outline" })}>
          Today
        </Link>
        <h2 className="text-lg font-semibold">{title}</h2>
        {canEdit ? (
          <p className="text-xs text-muted-foreground md:ml-auto">
            {/* A phone shows a list, with nothing to drag onto */}
            <span className="hidden md:inline">Drag a task to another day, or use its &quot;Change date&quot; button. </span>
            {NO_PATIENT_DATA}
          </p>
        ) : null}
      </div>

      <DndContext id="calendar" sensors={sensors} collisionDetection={pointerWithin} onDragStart={({ active }) => setActive(cards.find((c) => c.id === active.id) ?? null)} onDragEnd={onDragEnd} onDragCancel={() => setActive(null)}>
        <div className="hidden md:block">
          <table className="w-full table-fixed border-collapse rounded-xl border bg-card">
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr>
                {WEEKDAYS.map((d) => (
                  <th key={d} scope="col" className="border bg-muted/50 p-1 text-left text-xs font-semibold">
                    {d}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {weeks.map((week) => (
                <tr key={week[0]}>
                  {week.map((day) => (
                    <Day key={day} day={day} inMonth={day.startsWith(view.month)} cards={on(day)} {...shared} />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="space-y-3 md:hidden">
          {daysWithTasks.length === 0 ? <p className="text-sm text-muted-foreground">No tasks due this month.</p> : null}
          {daysWithTasks.map((day) => (
            <section key={day} aria-label={fullDay(day)} className="space-y-1.5">
              <h3 className="text-sm font-semibold text-muted-foreground">{format(parseISO(day), "EEEE, MMM d")}</h3>
              <ul className="space-y-2">
                {on(day).map((card) => (
                  <li key={card.id}>
                    <CalendarTask card={card} today={view.today} href={hrefOf(card)} onChangeDate={shared.onChangeDate} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        <Undated cards={undated} resetKey={view.month} {...shared} />
        <DragOverlay>{active ? <CalendarTask card={active} compact today={view.today} href="#" /> : null}</DragOverlay>
      </DndContext>

      <ChangeDateDialog card={changing} save={move} close={() => setChanging(null)} />
    </div>
  );
}
