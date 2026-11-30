"use client";

import { X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addItem, removeItem, tickItem } from "../card-actions";
import type { CardItem } from "../card-queries";
import { ITEM_MAX, MAX_ITEMS } from "../rules";
import { useRun } from "./use-run";

/** The checklist. `canTick` covers the assignee too; adding and removing is for the board's owners and editors (`canEdit`). */
export function Checklist({ cardId, items, canTick, canEdit }: { cardId: string; items: CardItem[]; canTick: boolean; canEdit: boolean }) {
  const { run, pending } = useRun();
  const [text, setText] = useState("");
  // Ticks show at once; the server's answer replaces them.
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [seen, setSeen] = useState(items);
  if (items !== seen) {
    setSeen(items);
    setTicked({});
  }
  return (
    <section aria-label="Checklist" className="space-y-2">
      <h3 className="font-semibold">Checklist</h3>
      {items.length === 0 ? <p className="text-sm text-muted-foreground">No checklist items.</p> : null}
      <ul className="space-y-1">
        {items.map((item) => {
          const done = ticked[item.id] ?? item.done;
          return (
            <li key={item.id} className="flex items-start gap-2">
              <label className="flex flex-1 items-start gap-2 py-1">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 shrink-0 accent-primary"
                  checked={done}
                  disabled={!canTick || pending}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setTicked((t) => ({ ...t, [item.id]: next }));
                    run(() => tickItem({ itemId: item.id, done: next }));
                  }}
                />
                <span className={done ? "text-muted-foreground line-through" : undefined}>{item.text}</span>
              </label>
              {canEdit ? (
                <Button size="icon-sm" variant="ghost" aria-label={`Remove item ${item.text}`} disabled={pending} onClick={() => run(() => removeItem({ itemId: item.id }))}>
                  <X aria-hidden />
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {canEdit && items.length < MAX_ITEMS ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => addItem({ cardId, text }),
              () => setText(""),
            );
          }}
        >
          <Input aria-label="New checklist item" value={text} onChange={(e) => setText(e.target.value)} maxLength={ITEM_MAX} required />
          <Button type="submit" variant="outline" disabled={pending}>
            Add item
          </Button>
        </form>
      ) : null}
    </section>
  );
}
