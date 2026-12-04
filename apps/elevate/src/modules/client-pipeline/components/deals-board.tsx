"use client";

/* eslint-disable security/detect-object-injection -- keys are typed status names */
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, TouchSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent, type KeyboardCoordinateGetter } from "@dnd-kit/core";
import { BellRing, GripVertical } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { NativeSelect } from "@/components/ui/native-select";
import { formatDateOnly } from "@/lib/time";
import { DEAL_STATUSES, STATUS_LABELS, type DealStatus } from "../constants";
import type { DealRow } from "../queries";
import { DealStatusChip } from "./deal-status-chip";
import { StatusDialog, type PipelineOptions } from "./status-dialog";

// The board view: one column per status. Drag a card by its grip (mouse, finger, or keyboard: space, arrows, space), or use the
// card's "Move to" menu; either opens the status dialog so the date, the note and (for Placed) the VAs are asked for.

const CARD_LIMIT = 25;
const COLUMN_STEP = 268;
const keyboardColumns: KeyboardCoordinateGetter = (event, { currentCoordinates }) => {
  if (event.code === "ArrowRight") return { ...currentCoordinates, x: currentCoordinates.x + COLUMN_STEP };
  if (event.code === "ArrowLeft") return { ...currentCoordinates, x: currentCoordinates.x - COLUMN_STEP };
  return undefined;
};

type Move = (deal: DealRow, to: DealStatus) => void;

function CardBody({ deal, canEdit, move, handle }: { deal: DealRow; canEdit: boolean; move?: Move; handle?: React.ReactNode }) {
  return (
    <div className="space-y-1.5 rounded-lg border bg-card p-2.5 text-sm shadow-sm">
      <div className="flex items-start justify-between gap-1">
        <Link href={`/client-pipeline/${deal.prospectId}`} className="font-medium text-primary underline-offset-4 hover:underline">
          {deal.businessName}
        </Link>
        {handle}
      </div>
      <p className="text-xs text-muted-foreground">{deal.roleTitle}</p>
      <p className="text-xs tabular-nums">
        {deal.status === "placed" ? `${deal.placedNames.length > 0 ? deal.placedNames.join(", ") : "Placed"} · ` : null}
        {deal.vas} {deal.vas === "1" ? "VA" : "VAs"} · since {formatDateOnly(deal.statusOn)}
      </p>
      {deal.status === "waiting_for_contract" && deal.waitingNote ? <DealStatusChip status={deal.status} note={deal.waitingNote} /> : null}
      {deal.followUp ? (
        <Badge variant="warning" className="gap-1">
          <BellRing className="size-3" aria-hidden />
          {deal.followUp === "due" ? "Follow-up due" : "Waiting too long"}
        </Badge>
      ) : null}
      {canEdit && move ? (
        <div>
          <label className="sr-only" htmlFor={`mv-${deal.dealId}`}>
            Move {deal.businessName}, {deal.roleTitle} to
          </label>
          <NativeSelect id={`mv-${deal.dealId}`} className="h-7 text-xs" value="" onChange={(e) => e.target.value && move(deal, e.target.value as DealStatus)}>
            <option value="">Move to...</option>
            {DEAL_STATUSES.filter((s) => s !== deal.status).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </NativeSelect>
        </div>
      ) : null}
    </div>
  );
}

function DraggableCard({ deal, canEdit, move }: { deal: DealRow; canEdit: boolean; move: Move }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: deal.dealId, data: { from: deal.status }, disabled: !canEdit });
  const handle = canEdit ? (
    <button type="button" aria-label={`Drag ${deal.businessName}, ${deal.roleTitle}, to another status. Press space, then the arrow keys, then space again.`} className="-mr-1 shrink-0 cursor-grab touch-none rounded p-0.5 text-muted-foreground hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing" {...attributes} {...listeners}>
      <GripVertical className="size-4" aria-hidden />
    </button>
  ) : null;
  return (
    <li ref={setNodeRef} className={isDragging ? "opacity-40" : undefined}>
      <CardBody deal={deal} canEdit={canEdit} move={move} handle={handle} />
    </li>
  );
}

function Column({ status, deals, canEdit, move }: { status: DealStatus; deals: DealRow[]; canEdit: boolean; move: Move }) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  const [limit, setLimit] = useState(CARD_LIMIT);
  return (
    <section ref={setNodeRef} aria-label={`${STATUS_LABELS[status]}, ${deals.length} ${deals.length === 1 ? "deal" : "deals"}`} className={`w-64 shrink-0 space-y-2 rounded-xl border bg-muted/30 p-2 ${isOver ? "ring-2 ring-primary" : ""}`}>
      <h2 className="flex items-center justify-between px-1 text-sm font-semibold">
        {STATUS_LABELS[status]}
        <Badge variant="secondary">{deals.length}</Badge>
      </h2>
      {deals.length === 0 ? <p className="px-1 py-3 text-xs text-muted-foreground">No deals here.</p> : null}
      <ul className="space-y-2">
        {deals.slice(0, limit).map((d) => (
          <DraggableCard key={d.dealId} deal={d} canEdit={canEdit} move={move} />
        ))}
      </ul>
      {deals.length > limit ? (
        <button type="button" className="w-full rounded-md border px-2 py-1 text-xs hover:bg-secondary/50" onClick={() => setLimit(limit + CARD_LIMIT)}>
          Show {Math.min(CARD_LIMIT, deals.length - limit)} more ({deals.length - limit} left)
        </button>
      ) : null}
    </section>
  );
}

export function DealsBoard({ deals, canEdit, options, today }: { deals: DealRow[]; canEdit: boolean; options: PipelineOptions; today: string }) {
  const [active, setActive] = useState<DealRow | null>(null);
  const [moving, setMoving] = useState<{ deal: DealRow; to: DealStatus } | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }), useSensor(KeyboardSensor, { coordinateGetter: keyboardColumns }));
  const columns = Object.fromEntries(DEAL_STATUSES.map((s) => [s, deals.filter((d) => d.status === s)])) as Record<DealStatus, DealRow[]>;
  const move: Move = (deal, to) => setMoving({ deal, to });

  const onDragStart = (e: DragStartEvent) => setActive(deals.find((d) => d.dealId === e.active.id) ?? null);
  const onDragEnd = (e: DragEndEvent) => {
    const deal = deals.find((d) => d.dealId === e.active.id);
    const to = e.over?.id as DealStatus | undefined;
    setActive(null);
    if (deal && to && to !== deal.status && (DEAL_STATUSES as readonly string[]).includes(to)) move(deal, to);
  };

  return (
    <>
      <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setActive(null)}>
        <div className="flex gap-3 overflow-x-auto pb-2" role="group" aria-label="Client pipeline board">
          {DEAL_STATUSES.map((s) => (
            <Column key={s} status={s} deals={columns[s]} canEdit={canEdit} move={move} />
          ))}
        </div>
        <DragOverlay>{active ? <CardBody deal={active} canEdit={false} /> : null}</DragOverlay>
      </DndContext>
      {moving ? (
        <StatusDialog
          deal={{ dealId: moving.deal.dealId, businessName: moving.deal.businessName, roleTitle: moving.deal.roleTitle, status: moving.deal.status, hasClient: moving.deal.hasClient, hasTimeZone: moving.deal.hasTimeZone }}
          initialStatus={moving.to}
          options={options}
          today={today}
          open
          onOpenChange={(o) => (o ? null : setMoving(null))}
        />
      ) : null}
    </>
  );
}
