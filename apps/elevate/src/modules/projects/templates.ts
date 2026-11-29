import { addDays, differenceInCalendarDays, format, parseISO } from "date-fns";
import { z } from "zod";
import { CARD_TITLE_MAX, CARD_TITLE_MIN, COLUMN_NAME_MAX, ITEM_MAX, LABEL_NAME_MAX, LABEL_TONES, MAX_COLUMNS, MAX_ITEMS, MAX_LABELS, MAX_TEMPLATE_OFFSET, MAX_TEMPLATE_TASKS, PRIORITIES, type LabelTone, type Priority } from "./rules";

// What a board template holds, and how a key date turns it into due dates. No server imports.

const text = (min: number, max: number) => z.string().min(min).max(max);

export const templateContentSchema = z
  .strictObject({
    version: z.literal(1),
    columns: z.array(z.strictObject({ name: text(1, COLUMN_NAME_MAX), isDone: z.boolean() })).min(1).max(MAX_COLUMNS),
    labels: z.array(z.strictObject({ name: text(1, LABEL_NAME_MAX), tone: z.enum(LABEL_TONES) })).max(MAX_LABELS),
    cards: z
      .array(
        z.strictObject({
          title: text(CARD_TITLE_MIN, CARD_TITLE_MAX),
          column: z.number().int().min(0),
          labels: z.array(z.number().int().min(0)).max(MAX_LABELS),
          priority: z.enum(PRIORITIES),
          dueOffsetDays: z.number().int().min(-MAX_TEMPLATE_OFFSET).max(MAX_TEMPLATE_OFFSET).nullable(),
          checklist: z.array(text(1, ITEM_MAX)).max(MAX_ITEMS),
        }),
      )
      .max(MAX_TEMPLATE_TASKS),
  })
  .superRefine((t, ctx) => {
    for (const [i, card] of t.cards.entries()) {
      const column = t.columns.at(card.column);
      if (!column || column.isDone) ctx.addIssue({ code: "custom", path: ["cards", i, "column"], message: "A starter task needs an open column." });
      if (card.labels.some((l) => l >= t.labels.length) || new Set(card.labels).size !== card.labels.length) ctx.addIssue({ code: "custom", path: ["cards", i, "labels"], message: "Unknown label." });
    }
  });

export type TemplateContent = z.infer<typeof templateContentSchema>;

/** The due date a task gets when the key date is this day. */
export function dueFromOffset(keyDate: string, offset: number | null): string | null {
  return offset === null ? null : format(addDays(parseISO(keyDate), offset), "yyyy-MM-dd");
}

export function offsetFromDue(keyDate: string, dueDate: string | null): number | null {
  return dueDate === null ? null : differenceInCalendarDays(parseISO(dueDate), parseISO(keyDate));
}

/** A board as a template reads it: live columns, labels and cards only, in board order. */
export type BoardSnapshot = {
  columns: { id: string; name: string; isDone: boolean }[];
  labels: { id: string; name: string; tone: LabelTone }[];
  cards: { columnId: string; title: string; priority: Priority; dueDate: string | null; labelIds: string[]; checklist: string[]; fromTicket: boolean }[];
};

/** A task made from a support ticket is never copied: its title is about someone's report, and everyone who makes boards sees templates. */
export function contentFromBoard(snapshot: BoardSnapshot, keyDate: string): { ok: true; content: TemplateContent; skippedTicketTasks: number } | { ok: false; error: string } {
  const open = snapshot.columns.findIndex((c) => !c.isDone);
  if (open < 0) return { ok: false, error: "A template needs a column that does not count as done." };
  const kept = snapshot.cards.filter((c) => !c.fromTicket);
  if (kept.length > MAX_TEMPLATE_TASKS) return { ok: false, error: `A template holds ${MAX_TEMPLATE_TASKS} starter tasks at most. Archive some tasks first.` };
  const cards = kept.map((card) => {
    const at = snapshot.columns.findIndex((c) => c.id === card.columnId);
    return {
      title: card.title,
      column: at < 0 || snapshot.columns.at(at)?.isDone ? open : at,
      labels: card.labelIds.map((id) => snapshot.labels.findIndex((l) => l.id === id)).filter((i) => i >= 0),
      priority: card.priority,
      dueOffsetDays: offsetFromDue(keyDate, card.dueDate),
      checklist: card.checklist,
    };
  });
  if (cards.some((c) => c.dueOffsetDays !== null && Math.abs(c.dueOffsetDays) > MAX_TEMPLATE_OFFSET)) return { ok: false, error: "A due date is more than two years from the key date." };
  const parsed = templateContentSchema.safeParse({
    version: 1,
    columns: snapshot.columns.map(({ name, isDone }) => ({ name, isDone })),
    labels: snapshot.labels.map(({ name, tone }) => ({ name, tone })),
    cards,
  });
  return parsed.success ? { ok: true, content: parsed.data, skippedTicketTasks: snapshot.cards.length - kept.length } : { ok: false, error: "This board cannot be saved as a template." };
}

/** When a starter task is due, in words, counted from the key date. */
export function offsetLabel(offset: number | null): string {
  if (offset === null) return "no date";
  if (offset === 0) return "same day";
  const days = Math.abs(offset);
  return `${days} ${days === 1 ? "day" : "days"} ${offset > 0 ? "after" : "before"}`;
}
