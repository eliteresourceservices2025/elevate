"use client";

import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, TouchSensor, closestCorners, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { GripVertical } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { createCard } from "../card-actions";
import type { BoardView as Board, CardChip } from "../card-queries";
import { CARD_TITLE_MAX, CARD_TITLE_MIN } from "../rules";
import { CardChipView } from "./card-chip";
import { NO_PATIENT_DATA } from "./shared";
import { useMoveCard } from "./use-move-card";
import { useRun } from "./use-run";

const SHOWN = 25; // cards per column before "Show more"

type Column = Board["columns"][number];
type Move = (cardId: string, columnId: string, beforeCardId: string | null) => void;

/** Where a card goes: a column and the card it should come before (null: the end). Mirrors what the server is asked to do. */
function moved(columns: Column[], cardId: string, columnId: string, beforeCardId: string | null): Column[] {
  const card = columns.flatMap((c) => c.cards).find((c) => c.id === cardId);
  if (!card) return columns;
  return columns.map((col) => {
    const others = col.cards.filter((c) => c.id !== cardId);
    if (col.id !== columnId) return { ...col, cards: others };
    const at = beforeCardId ? others.findIndex((c) => c.id === beforeCardId) : -1;
    return { ...col, cards: at < 0 ? [...others, card] : [...others.slice(0, at), card, ...others.slice(at)] };
  });
}

function MoveMenu({ card, column, columns, disabled, move }: { card: CardChip; column: Column; columns: Column[]; disabled: boolean; move: Move }) {
  const choose = (value: string) => {
    if (value === "top") return move(card.id, column.id, column.cards.find((c) => c.id !== card.id)?.id ?? null);
    if (value === "bottom") return move(card.id, column.id, null);
    if (value) move(card.id, value, null);
  };
  return (
    <NativeSelect aria-label={`Move ${card.title} to`} className="h-(--control-h-sm) text-xs" disabled={disabled} value="" onChange={(e) => choose(e.target.value)}>
      <option value="">Move to...</option>
      {columns
        .filter((c) => c.id !== column.id)
        .map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      <option value="top">Top of this column</option>
      <option value="bottom">Bottom of this column</option>
    </NativeSelect>
  );
}

function SortableCard({ card, column, columns, href, canEdit, pending, move }: { card: CardChip; column: Column; columns: Column[]; href: string; canEdit: boolean; pending: boolean; move: Move }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: card.id, disabled: !canEdit || pending });
  return (
    <li ref={setNodeRef} style={{ transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined, transition }} className={isDragging ? "opacity-40" : undefined}>
      <CardChipView
        card={card}
        href={href}
        handle={
          canEdit ? (
            <button type="button" aria-label={`Drag ${card.title}. Press space, then the arrow keys, then space again.`} className="-mr-1 shrink-0 cursor-grab touch-none rounded p-0.5 text-muted-foreground hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing" {...attributes} {...listeners}>
              <GripVertical className="size-4" aria-hidden />
            </button>
          ) : null
        }
        footer={canEdit ? <MoveMenu card={card} column={column} columns={columns} disabled={pending} move={move} /> : null}
      />
    </li>
  );
}

function AddCard({ boardId, column }: { boardId: string; column: Column }) {
  const { run, pending } = useRun();
  const [title, setTitle] = useState("");
  return (
    <form
      className="flex gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () => createCard({ boardId, columnId: column.id, title }),
          () => setTitle(""),
        );
      }}
    >
      <Input aria-label={`New task in ${column.name}`} placeholder="New task" value={title} onChange={(e) => setTitle(e.target.value)} minLength={CARD_TITLE_MIN} maxLength={CARD_TITLE_MAX} required />
      <Button type="submit" variant="outline" disabled={pending} aria-label="Add task">
        Add
      </Button>
    </form>
  );
}

function BoardColumn({ boardId, column, columns, canEdit, pending, move }: { boardId: string; column: Column; columns: Column[]; canEdit: boolean; pending: boolean; move: Move }) {
  const { setNodeRef, isOver } = useDroppable({ id: column.id });
  const [limit, setLimit] = useState(SHOWN);
  return (
    <section ref={setNodeRef} aria-label={`${column.name}, ${column.cards.length} ${column.cards.length === 1 ? "task" : "tasks"}`} className={`flex w-72 shrink-0 flex-col gap-2 rounded-xl border bg-muted/30 p-2 ${isOver ? "ring-2 ring-primary" : ""}`}>
      <h2 className="flex items-center justify-between gap-2 px-1 text-sm font-semibold">
        {column.name}
        <Badge variant="secondary">{column.cards.length}</Badge>
      </h2>
      {column.cards.length === 0 ? <p className="px-1 py-3 text-xs text-muted-foreground">No tasks.</p> : null}
      <SortableContext items={column.cards.slice(0, limit).map((c) => c.id)} strategy={verticalListSortingStrategy}>
        <ul className="space-y-2">
          {column.cards.slice(0, limit).map((c) => (
            <SortableCard key={c.id} card={c} column={column} columns={columns} href={`/projects/${boardId}?card=${c.id}`} canEdit={canEdit} pending={pending} move={move} />
          ))}
        </ul>
      </SortableContext>
      {column.cards.length > limit ? (
        <Button variant="outline" size="sm" onClick={() => setLimit(limit + SHOWN)}>
          Show more ({column.cards.length - limit} left)
        </Button>
      ) : null}
      {canEdit ? <AddCard boardId={boardId} column={column} /> : null}
    </section>
  );
}

/** The board. Drag a card by its grip (mouse, finger, or space and the arrow keys), or use the card's "Move to" menu. */
export function BoardView({ view, canEdit }: { view: Board; canEdit: boolean }) {
  const { move: send, pending } = useMoveCard();
  const [columns, setColumns] = useState(view.columns);
  const [seen, setSeen] = useState(view.columns);
  // Whatever the server says wins when the page's data changes; between, a move shows at once.
  if (view.columns !== seen) {
    setSeen(view.columns);
    setColumns(view.columns);
  }
  const [active, setActive] = useState<CardChip | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));

  const move: Move = (cardId, columnId, beforeCardId) => {
    setColumns((now) => moved(now, cardId, columnId, beforeCardId));
    // Not saved: only this card goes back, into the columns as they are now (they may have been read again meanwhile).
    const home = columns.find((c) => c.cards.some((x) => x.id === cardId));
    const next = home?.cards[home.cards.findIndex((x) => x.id === cardId) + 1]?.id ?? null;
    const back = () => home && setColumns((now) => moved(now, cardId, home.id, next));
    send({ cardId, columnId, beforeCardId }, columns.flatMap((c) => c.cards).find((c) => c.id === cardId)?.ticketRef ?? null, back);
  };

  const onDragStart = ({ active }: DragStartEvent) => setActive(columns.flatMap((c) => c.cards).find((c) => c.id === active.id) ?? null);
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setActive(null);
    if (!over || over.id === active.id) return;
    const cardId = String(active.id);
    const from = columns.find((c) => c.cards.some((x) => x.id === cardId));
    const onColumn = columns.find((c) => c.id === over.id);
    const to = onColumn ?? columns.find((c) => c.cards.some((x) => x.id === over.id));
    if (!from || !to) return;
    if (onColumn) {
      if (from.id !== to.id) move(cardId, to.id, null);
      return;
    }
    const at = to.cards.findIndex((c) => c.id === over.id);
    // Moving down inside a column lands after the card under the pointer; every other drop lands before it.
    const down = from.id === to.id && from.cards.findIndex((c) => c.id === cardId) < at;
    move(cardId, to.id, down ? (to.cards[at + 1]?.id ?? null) : String(over.id));
  };

  return (
    <div className="space-y-2">
      {canEdit ? <p className="text-xs text-muted-foreground">Task titles can be seen by everyone on this board and by anyone assigned. {NO_PATIENT_DATA}</p> : null}
      <DndContext id="board" sensors={sensors} collisionDetection={closestCorners} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setActive(null)}>
        <div className="flex items-start gap-3 overflow-x-auto pb-2" role="group" aria-label="Columns">
          {columns.map((c) => (
            <BoardColumn key={c.id} boardId={view.board.id} column={c} columns={columns} canEdit={canEdit} pending={pending} move={move} />
          ))}
        </div>
        <DragOverlay>{active ? <CardChipView card={active} href="#" /> : null}</DragOverlay>
      </DndContext>
    </div>
  );
}
