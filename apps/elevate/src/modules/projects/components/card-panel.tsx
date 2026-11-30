"use client";

import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { DualZoneTime } from "@/components/dual-zone-time";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { useUnsavedChanges } from "@/components/unsaved-changes";
import { activityText } from "../activity-text";
import { archiveCard, restoreCard, setAssignees, updateCard } from "../card-actions";
import type { CardDetail } from "../card-queries";
import { setWatching } from "../comment-actions";
import { CARD_DESCRIPTION_MAX, CARD_TITLE_MAX, CARD_TITLE_MIN, PRIORITIES, PRIORITY_LABELS } from "../rules";
import { CardFiles } from "./card-files";
import { Checklist } from "./checklist";
import { Comments } from "./comments";
import { LabelChip, NO_PATIENT_DATA } from "./shared";
import { useMoveCard } from "./use-move-card";
import { useRun } from "./use-run";

/** A text box that follows the server until it is edited, so a reload never overwrites what is being typed. */
function useDraft(saved: string) {
  const [draft, setDraft] = useState(saved);
  const [seen, setSeen] = useState(saved);
  if (saved !== seen) {
    setSeen(saved);
    if (draft === seen) setDraft(saved);
  }
  return [draft, setDraft, draft !== saved] as const;
}

function Fields({ card, canEdit }: { card: CardDetail; canEdit: boolean }) {
  const { run, pending } = useRun();
  const { move, pending: moving } = useMoveCard();
  const [title, setTitle, titleChanged] = useDraft(card.title);
  const [description, setDescription, descriptionChanged] = useDraft(card.description);
  const [start, setStart] = useDraft(card.startDate ?? "");
  const [due, setDue] = useDraft(card.dueDate ?? "");
  useUnsavedChanges(canEdit && (titleChanged || descriptionChanged));
  const save = (change: Record<string, unknown>) => run(() => updateCard({ cardId: card.id, ...change }));
  const saveDate = (field: "startDate" | "dueDate", value: string, was: string | null) => {
    if (value !== (was ?? "")) save({ [field]: value || null });
  };
  const free = card.assignable.filter((p) => !card.assignees.some((a) => a.userId === p.userId));

  return (
    <div className="space-y-4">
      {canEdit ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            save({ title });
          }}
        >
          <Input aria-label="Title" value={title} onChange={(e) => setTitle(e.target.value)} minLength={CARD_TITLE_MIN} maxLength={CARD_TITLE_MAX} required />
          {titleChanged ? (
            <Button type="submit" disabled={pending}>
              Save title
            </Button>
          ) : null}
        </form>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="card-column">Column</Label>
          <NativeSelect id="card-column" value={card.columnId} disabled={!canEdit || pending || moving} onChange={(e) => move({ cardId: card.id, columnId: e.target.value, beforeCardId: null }, card.ticketRef)}>
            {card.columns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="card-priority">Priority</Label>
          <NativeSelect id="card-priority" value={card.priority} disabled={!canEdit || pending} onChange={(e) => save({ priority: e.target.value })}>
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {PRIORITY_LABELS[p]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="card-start">Start date</Label>
          <Input id="card-start" type="date" value={start} disabled={!canEdit} onChange={(e) => setStart(e.target.value)} onBlur={() => saveDate("startDate", start, card.startDate)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="card-due">Due date</Label>
          <Input id="card-due" type="date" value={due} disabled={!canEdit} onChange={(e) => setDue(e.target.value)} onBlur={() => saveDate("dueDate", due, card.dueDate)} />
        </div>
      </div>

      <section aria-label="Assigned" className="space-y-2">
        <h3 className="font-semibold">Assigned</h3>
        {card.assignees.length === 0 ? <p className="text-sm text-muted-foreground">Nobody yet.</p> : null}
        <ul className="flex flex-wrap gap-2">
          {card.assignees.map((a) => (
            <li key={a.userId} className="flex items-center gap-1 rounded-full border bg-card py-0.5 pr-1 pl-2.5 text-sm">
              {a.name}
              {a.member ? null : <Badge variant="secondary">VA</Badge>}
              {canEdit ? (
                <Button size="icon-xs" variant="ghost" aria-label={`Unassign ${a.name}`} disabled={pending} onClick={() => run(() => setAssignees({ cardId: card.id, userIds: card.assignees.filter((x) => x.userId !== a.userId).map((x) => x.userId) }))}>
                  <X aria-hidden />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {card.hasVa ? <Alert variant="info">A VA is assigned and can read every comment.</Alert> : null}
        {canEdit ? (
          <NativeSelect aria-label="Assign a person" value="" disabled={pending} onChange={(e) => e.target.value && run(() => setAssignees({ cardId: card.id, userIds: [...card.assignees.map((a) => a.userId), e.target.value] }))}>
            <option value="">Assign a person...</option>
            {free.map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.name}
              </option>
            ))}
          </NativeSelect>
        ) : null}
      </section>

      {card.boardLabels.length > 0 ? (
        <fieldset className="space-y-1">
          <legend className="font-semibold">Labels</legend>
          <div className="flex flex-wrap gap-3">
            {card.boardLabels.map((l) => (
              <label key={l.id} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={card.labelIds.includes(l.id)}
                  disabled={!canEdit || pending}
                  onChange={(e) => save({ labelIds: e.target.checked ? [...card.labelIds, l.id] : card.labelIds.filter((id) => id !== l.id) })}
                />
                <LabelChip name={l.name} tone={l.tone} />
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}

      <section aria-label="Description" className="space-y-2">
        <h3 className="font-semibold">Description</h3>
        {canEdit ? (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              save({ description });
            }}
          >
            <Textarea aria-label="Description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={CARD_DESCRIPTION_MAX} rows={5} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">Only board members see this. {NO_PATIENT_DATA}</p>
              {descriptionChanged ? (
                <Button type="submit" size="sm" disabled={pending}>
                  Save description
                </Button>
              ) : null}
            </div>
          </form>
        ) : (
          <p className="break-words whitespace-pre-wrap">{card.description || "No description."}</p>
        )}
      </section>
    </div>
  );
}

/** One card in a side panel (full screen on a phone). `closeHref` is the page without the card. */
export function CardPanel({ card, closeHref, boardArchived, userCanManage }: { card: CardDetail; closeHref: string; boardArchived: boolean; userCanManage: boolean }) {
  const router = useRouter();
  const { run, pending } = useRun();
  const confirm = useConfirm();
  const editor = card.access === "owner" || card.access === "editor";
  const canEdit = editor && !boardArchived && !card.archived;
  return (
    <Sheet open onOpenChange={(open) => !open && router.push(closeHref, { scroll: false })}>
      <SheetContent className="gap-5 overflow-y-auto p-4 data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <SheetHeader className="p-0 pr-10">
          <SheetTitle className="text-lg break-words">{card.title}</SheetTitle>
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {card.completed ? <Badge variant="success">Done</Badge> : null}
            {card.ticketRef ? <Badge variant="outline">From ticket {card.ticketRef}</Badge> : null}
            {card.archived ? <Badge variant="secondary">Archived</Badge> : null}
          </p>
        </SheetHeader>
        <Fields card={card} canEdit={canEdit} />
        <Checklist cardId={card.id} items={card.items} canTick={canEdit} canEdit={canEdit} />
        <CardFiles cardId={card.id} files={card.files} canEdit={canEdit} />
        <Comments cardId={card.id} comments={card.comments} canComment={canEdit} isOwner={userCanManage} mentionable={card.mentionable} />
        <div className="flex flex-wrap gap-2 border-t pt-3">
          <label className="mr-auto flex items-center gap-2">
            <input type="checkbox" className="size-4 accent-primary" checked={card.watching} disabled={pending || boardArchived || card.archived} onChange={(e) => run(() => setWatching({ cardId: card.id, watching: e.target.checked }))} />
            Tell me about new comments
          </label>
          {canEdit ? (
            <Button
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={async () => {
                if (await confirm({ title: "Archive this task?", description: "It leaves the board. Nothing is deleted.", confirmLabel: "Archive task" }))
                  run(
                    () => archiveCard({ cardId: card.id }),
                    () => router.push(closeHref, { scroll: false }),
                  );
              }}
            >
              Archive task
            </Button>
          ) : null}
          {editor && card.archived && !boardArchived ? (
            <Button variant="outline" size="sm" disabled={pending} onClick={() => run(() => restoreCard({ cardId: card.id }))}>
              Restore task
            </Button>
          ) : null}
        </div>
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold">History</summary>
          <ul className="mt-2 space-y-1">
            {card.activity.map((a) => (
              <li key={a.id} className="text-muted-foreground">
                <span className="font-medium text-foreground">{a.actorName ?? "ELEVATE"}</span> {activityText(a.kind, a.from, a.to)} · <DualZoneTime at={a.createdAt} variant="compact" />
              </li>
            ))}
          </ul>
        </details>
      </SheetContent>
    </Sheet>
  );
}
