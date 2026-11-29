import "server-only";
import { asc, isNotNull, isNull } from "drizzle-orm";
import { authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { BUILTIN_TEMPLATES } from "./builtin-templates";
import { boardTemplates } from "./schema";
import { readTemplateContent, todayFor } from "./service";
import type { TemplateContent } from "./templates";
import { boardListSchema } from "./validators";

// Reading templates. Every query starts with requireUser(); pages wrap them in orNotFound().

export type TemplateSummary = {
  id: string;
  name: string;
  description: string;
  dateLabel: string;
  builtin: boolean;
  archived: boolean;
  /** False when what it holds cannot be read: it cannot make a board, only be archived. */
  readable: boolean;
  columns: string[];
  tasks: { title: string; dueOffsetDays: number | null; checklist: string[] }[];
};

const holds = (content: TemplateContent | null) => ({
  readable: content !== null,
  columns: content?.columns.map((c) => c.name) ?? [],
  tasks: content?.cards.map(({ title, dueOffsetDays, checklist }) => ({ title, dueOffsetDays, checklist })) ?? [],
});

async function saved(archived: boolean): Promise<TemplateSummary[]> {
  const rows = await db
    .select()
    .from(boardTemplates)
    .where(archived ? isNotNull(boardTemplates.archivedAt) : isNull(boardTemplates.archivedAt))
    .orderBy(asc(boardTemplates.name));
  return rows.map((r) => ({ id: r.id, name: r.name, description: r.description, dateLabel: r.dateLabel, builtin: false, archived, ...holds(readTemplateContent(r.id, r.contentEnc)) }));
}

const builtins = (): TemplateSummary[] => BUILTIN_TEMPLATES.map((t) => ({ id: t.id, name: t.name, description: t.description, dateLabel: t.dateLabel, builtin: true, archived: false, ...holds(t.content) }));

/** A template as New board offers it: how many checklist items a task has, not their words (they are not needed there). */
export type TemplateChoice = Pick<TemplateSummary, "id" | "name" | "description" | "dateLabel" | "builtin" | "columns"> & {
  tasks: { title: string; dueOffsetDays: number | null; checklistItems: number }[];
};

/** What a new board can start from: the built-in templates, then the saved ones that can be read. */
export async function listTemplates(): Promise<TemplateChoice[]> {
  const user = await requireUser();
  await authorize(user, "projects.create_board");
  const all = [...builtins(), ...(await saved(false)).filter((t) => t.readable)];
  return all.map(({ id, name, description, dateLabel, builtin, columns, tasks }) => ({
    id,
    name,
    description,
    dateLabel,
    builtin,
    columns,
    tasks: tasks.map(({ title, dueOffsetDays, checklist }) => ({ title, dueOffsetDays, checklistItems: checklist.length })),
  }));
}

/** The built-in templates with everything in them, for Settings > Board templates. */
export async function listBuiltinTemplates(): Promise<TemplateSummary[]> {
  const user = await requireUser();
  await authorize(user, "projects.manage_templates");
  return builtins();
}

/** Today in the person's own zone: what a key date field starts with. */
export async function templateToday(): Promise<string> {
  const user = await requireUser();
  await authorize(user, "projects.create_board");
  return todayFor(db, user.id);
}

/** For Settings > Board templates: the saved ones, current or archived. */
export async function listManagedTemplates(input: unknown): Promise<TemplateSummary[]> {
  const user = await requireUser();
  await authorize(user, "projects.manage_templates");
  const { archived } = boardListSchema.parse(input);
  return saved(archived);
}
