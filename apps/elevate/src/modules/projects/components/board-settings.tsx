"use client";

import { DndContext, KeyboardSensor, PointerSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { SelectField, TextField } from "@/components/form-fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { addColumn, addLabel, archiveBoard, archiveColumn, archiveLabel, moveColumn, removeMember, renameColumn, restoreBoard, setColumnDone, setMember, updateBoard, updateLabel } from "../board-actions";
import type { BoardSettings } from "../board-queries";
import { BOARD_DESCRIPTION_MAX, BOARD_NAME_MAX, BOARD_NAME_MIN, COLUMN_NAME_MAX, LABEL_NAME_MAX, LABEL_TONES, MAX_COLUMNS, MAX_LABELS, MEMBER_ROLES, type LabelTone, type MemberRole } from "../rules";
import { SaveTemplate } from "./save-template";
import { LabelChip, ROLE_NAMES, TONE_NAMES } from "./shared";
import { useRun } from "./use-run";

// Board settings: the name, who is on it, its columns and labels, and archiving. Owners change members and the name; owners and editors
// change columns and labels. The server checks every one of these again.

function Section({ id, title, hint, children }: { id: string; title: string; hint?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="space-y-3">
      <h2 id={id} className="text-lg font-semibold">
        {title}
      </h2>
      {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
      {children}
    </section>
  );
}

function Details({ board }: { board: BoardSettings["board"] }) {
  const { run, pending } = useRun();
  const [name, setName] = useState(board.name);
  const [description, setDescription] = useState(board.description);
  // Someone else's change shows in a field nobody here has typed in.
  const [seen, setSeen] = useState({ name: board.name, description: board.description });
  if (board.name !== seen.name || board.description !== seen.description) {
    if (name === seen.name) setName(board.name);
    if (description === seen.description) setDescription(board.description);
    setSeen({ name: board.name, description: board.description });
  }
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => updateBoard({ boardId: board.id, name, description }));
      }}
    >
      <TextField id="board-name" label="Board name" value={name} onChange={(e) => setName(e.target.value)} minLength={BOARD_NAME_MIN} maxLength={BOARD_NAME_MAX} required />
      <div className="space-y-1.5">
        <Label htmlFor="board-description">What is this board for?</Label>
        <Textarea id="board-description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={BOARD_DESCRIPTION_MAX} rows={3} />
      </div>
      <Button type="submit" disabled={pending || (name === board.name && description === board.description)}>
        Save board
      </Button>
    </form>
  );
}

function Members({ view }: { view: BoardSettings }) {
  const { run, pending } = useRun();
  const confirm = useConfirm();
  const owner = view.role === "owner";
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState<MemberRole>("editor");
  const boardId = view.board.id;
  return (
    <div className="space-y-3">
      <ul className="divide-y rounded-xl border bg-card">
        {view.members.map((m) => (
          <li key={m.userId} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
            <span className="font-medium">{m.name}</span>
            {owner ? (
              <span className="flex items-center gap-2">
                <NativeSelect aria-label={`Role of ${m.name}`} value={m.role} disabled={pending || view.board.archived} onChange={(e) => run(() => setMember({ boardId, userId: m.userId, role: e.target.value }))}>
                  {MEMBER_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_NAMES[r]}
                    </option>
                  ))}
                </NativeSelect>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  aria-label={`Remove ${m.name}`}
                  onClick={async () => {
                    if (await confirm({ title: `Remove ${m.name}?`, description: "They can no longer open this board, and they are taken off its tasks.", confirmLabel: "Remove member", destructive: true }))
                      run(() => removeMember({ boardId, userId: m.userId }));
                  }}
                >
                  Remove
                </Button>
              </span>
            ) : (
              <span className="text-muted-foreground">{ROLE_NAMES[m.role]}</span>
            )}
          </li>
        ))}
      </ul>
      {owner && !view.board.archived ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => setMember({ boardId, userId, role }),
              () => setUserId(""),
            );
          }}
        >
          <SelectField id="member-person" label="Person" value={userId} onChange={(e) => setUserId(e.target.value)} required>
            <option value="">Choose a person</option>
            {view.candidates.map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.name}
              </option>
            ))}
          </SelectField>
          <SelectField id="member-role" label="Role" value={role} onChange={(e) => setRole(e.target.value as MemberRole)}>
            {MEMBER_ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_NAMES[r]}
              </option>
            ))}
          </SelectField>
          <Button type="submit" disabled={pending || !userId}>
            Add member
          </Button>
        </form>
      ) : null}
    </div>
  );
}

type Column = BoardSettings["columns"][number];

function ColumnRow({ column, index, count, disabled, move }: { column: Column; index: number; count: number; disabled: boolean; move: (from: number, to: number) => void }) {
  const { run, pending } = useRun();
  const [name, setName] = useState(column.name);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: column.id, disabled });
  return (
    <li ref={setNodeRef} style={{ transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined, transition }} className={`flex flex-wrap items-center gap-2 bg-card p-3 ${isDragging ? "opacity-60" : ""}`}>
      {disabled ? null : (
        <button type="button" aria-label={`Drag column ${column.name}`} className="cursor-grab touch-none rounded p-1 text-muted-foreground hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring" {...attributes} {...listeners}>
          <GripVertical className="size-4" aria-hidden />
        </button>
      )}
      <form
        className="flex min-w-48 flex-1 items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => renameColumn({ columnId: column.id, name }));
        }}
      >
        <Input aria-label={`Name of column ${column.name}`} value={name} onChange={(e) => setName(e.target.value)} maxLength={COLUMN_NAME_MAX} required disabled={disabled} />
        {disabled ? null : (
          <Button type="submit" size="sm" variant="outline" aria-label={`Save name of ${column.name}`} disabled={pending || name === column.name}>
            Save
          </Button>
        )}
      </form>
      <label className="flex items-center gap-1.5 text-sm">
        <input type="checkbox" className="size-4 accent-primary" checked={column.isDone} disabled={disabled || pending} onChange={(e) => run(() => setColumnDone({ columnId: column.id, isDone: e.target.checked }))} />
        Counts as done
      </label>
      {disabled ? null : (
        <span className="flex gap-1">
          <Button size="icon-sm" variant="ghost" aria-label={`Move ${column.name} up`} disabled={pending || index === 0} onClick={() => move(index, index - 1)}>
            <ArrowUp aria-hidden />
          </Button>
          <Button size="icon-sm" variant="ghost" aria-label={`Move ${column.name} down`} disabled={pending || index === count - 1} onClick={() => move(index, index + 1)}>
            <ArrowDown aria-hidden />
          </Button>
          <Button size="sm" variant="ghost" aria-label={`Archive column ${column.name}`} disabled={pending || count === 1} onClick={() => run(() => archiveColumn({ columnId: column.id }))}>
            Archive
          </Button>
        </span>
      )}
    </li>
  );
}

function Columns({ view, disabled }: { view: BoardSettings; disabled: boolean }) {
  const { run, pending } = useRun();
  const [name, setName] = useState("");
  const [order, setOrder] = useState(view.columns);
  const [seen, setSeen] = useState(view.columns);
  // The server's order wins whenever the page's data changes.
  if (view.columns !== seen) {
    setSeen(view.columns);
    setOrder(view.columns);
  }
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= order.length) return;
    const next = arrayMove(order, from, to);
    setOrder(next);
    const moved = next[to];
    run(() => moveColumn({ columnId: moved.id, beforeColumnId: next[to + 1]?.id ?? null }));
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over) return;
    move(
      order.findIndex((c) => c.id === active.id),
      order.findIndex((c) => c.id === over.id),
    );
  };
  return (
    <div className="space-y-3">
      <DndContext id="board-columns" sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={order.map((c) => c.id)} strategy={verticalListSortingStrategy}>
          <ul className="divide-y overflow-clip rounded-xl border">
            {order.map((c, i) => (
              <ColumnRow key={`${c.id}:${c.name}`} column={c} index={i} count={order.length} disabled={disabled} move={move} />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      {disabled || order.length >= MAX_COLUMNS ? null : (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => addColumn({ boardId: view.board.id, name }),
              () => setName(""),
            );
          }}
        >
          <TextField id="new-column" label="New column name" value={name} onChange={(e) => setName(e.target.value)} maxLength={COLUMN_NAME_MAX} required />
          <Button type="submit" disabled={pending}>
            Add column
          </Button>
        </form>
      )}
    </div>
  );
}

function ToneSelect({ id, label, value, onChange, disabled }: { id: string; label: string; value: LabelTone; onChange: (tone: LabelTone) => void; disabled?: boolean }) {
  return (
    <NativeSelect id={id} aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as LabelTone)}>
      {LABEL_TONES.map((t) => (
        <option key={t} value={t}>
          {TONE_NAMES[t]}
        </option>
      ))}
    </NativeSelect>
  );
}

function LabelRow({ label, disabled }: { label: BoardSettings["labels"][number]; disabled: boolean }) {
  const { run, pending } = useRun();
  const [name, setName] = useState(label.name);
  const [tone, setTone] = useState<LabelTone>(label.tone);
  return (
    <li className="p-3">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => updateLabel({ labelId: label.id, name, tone }));
        }}
      >
        <LabelChip name={label.name} tone={tone} />
        <Input className="min-w-40 flex-1" aria-label={`Name of label ${label.name}`} value={name} onChange={(e) => setName(e.target.value)} maxLength={LABEL_NAME_MAX} required disabled={disabled} />
        <ToneSelect id={`tone-${label.id}`} label={`Colour of ${label.name}`} value={tone} onChange={setTone} disabled={disabled} />
        {disabled ? null : (
          <>
            <Button type="submit" size="sm" variant="outline" aria-label={`Save label ${label.name}`} disabled={pending || (name === label.name && tone === label.tone)}>
              Save
            </Button>
            <Button type="button" size="sm" variant="ghost" aria-label={`Remove label ${label.name}`} disabled={pending} onClick={() => run(() => archiveLabel({ labelId: label.id }))}>
              Remove
            </Button>
          </>
        )}
      </form>
    </li>
  );
}

function Labels({ view, disabled }: { view: BoardSettings; disabled: boolean }) {
  const { run, pending } = useRun();
  const [name, setName] = useState("");
  const [tone, setTone] = useState<LabelTone>("neutral");
  return (
    <div className="space-y-3">
      {view.labels.length === 0 ? <p className="text-sm text-muted-foreground">No labels yet.</p> : null}
      <ul className="divide-y rounded-xl border bg-card empty:hidden">
        {view.labels.map((l) => (
          <LabelRow key={`${l.id}:${l.name}:${l.tone}`} label={l} disabled={disabled} />
        ))}
      </ul>
      {disabled || view.labels.length >= MAX_LABELS ? null : (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => addLabel({ boardId: view.board.id, name, tone }),
              () => setName(""),
            );
          }}
        >
          <TextField id="new-label" label="New label name" value={name} onChange={(e) => setName(e.target.value)} maxLength={LABEL_NAME_MAX} required />
          <ToneSelect id="new-label-tone" label="Colour of the new label" value={tone} onChange={setTone} />
          <Button type="submit" disabled={pending}>
            Add label
          </Button>
        </form>
      )}
    </div>
  );
}

function LeavePanel({ view }: { view: BoardSettings }) {
  const { run, pending } = useRun();
  const router = useRouter();
  const confirm = useConfirm();
  return (
    <Button
      variant="outline"
      disabled={pending}
      onClick={async () => {
        if (await confirm({ title: `Leave ${view.board.name}?`, description: "You can no longer open this board, and you are taken off its tasks.", confirmLabel: "Leave board", destructive: true }))
          run(
            () => removeMember({ boardId: view.board.id, userId: view.userId }),
            () => router.push("/projects"),
          );
      }}
    >
      Leave board
    </Button>
  );
}

function ArchivePanel({ view }: { view: BoardSettings }) {
  const { run, pending } = useRun();
  const router = useRouter();
  const confirm = useConfirm();
  const boardId = view.board.id;
  if (view.board.archived) {
    return (
      <Button variant="outline" disabled={pending} onClick={() => run(() => restoreBoard({ boardId }))}>
        Restore board
      </Button>
    );
  }
  return (
    <Button
      variant="destructive"
      disabled={pending}
      onClick={async () => {
        if (await confirm({ title: `Archive ${view.board.name}?`, description: "Nothing is deleted. Nobody can change it until it is restored.", confirmLabel: "Archive board" }))
          run(
            () => archiveBoard({ boardId }),
            () => router.push("/projects"),
          );
      }}
    >
      Archive board
    </Button>
  );
}

/** `templatesFrom` is today when this person may save templates, else null. */
export function BoardSettingsPanels({ view, templatesFrom }: { view: BoardSettings; templatesFrom: string | null }) {
  const owner = view.role === "owner";
  const locked = view.board.archived || view.role === "viewer";
  return (
    <>
      {owner && !view.board.archived ? (
        <Section id="details-heading" title="Board">
          <Details board={view.board} />
        </Section>
      ) : null}
      <Section id="members-heading" title="Members" hint="Only internal staff can be members. Owners manage the board, editors work on tasks, viewers only read.">
        <Members view={view} />
      </Section>
      <Section id="columns-heading" title="Columns" hint="Drag a column to change the order. A task in a column that counts as done is done.">
        <Columns view={view} disabled={locked} />
      </Section>
      <Section id="labels-heading" title="Labels">
        <Labels view={view} disabled={locked} />
      </Section>
      {templatesFrom ? (
        <Section id="save-template-heading" title="Save as template" hint="A new board can then start with this board's columns, labels and tasks.">
          <SaveTemplate boardId={view.board.id} version={view.version} today={templatesFrom} />
        </Section>
      ) : null}
      <Section id="leave-heading" title="Leave this board" hint="A board always keeps one owner: if that is you, make someone else an owner first.">
        <LeavePanel view={view} />
      </Section>
      {owner ? (
        <Section id="archive-heading" title={view.board.archived ? "Archived board" : "Archive board"}>
          <ArchivePanel view={view} />
        </Section>
      ) : null}
    </>
  );
}
