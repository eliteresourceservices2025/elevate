import { describe, expect, it } from "vitest";
import { BUILTIN_TEMPLATES } from "./builtin-templates";
import { contentFromBoard, dueFromOffset, offsetFromDue, offsetLabel, templateContentSchema, type BoardSnapshot, type TemplateContent } from "./templates";

describe("due offsets", () => {
  it("counts calendar days across month, year and leap-day edges", () => {
    expect(dueFromOffset("2028-03-01", -1)).toBe("2028-02-29");
    expect(dueFromOffset("2027-01-01", -1)).toBe("2026-12-31");
    expect(dueFromOffset("2026-11-28", 0)).toBe("2026-11-28");
    expect(dueFromOffset("2026-11-28", null)).toBeNull();
    expect(offsetFromDue("2028-03-01", "2028-02-29")).toBe(-1);
    expect(offsetFromDue("2026-11-28", null)).toBeNull();
  });
});

describe("built-in templates", () => {
  it("are all valid, with the approved number of tasks", () => {
    for (const t of BUILTIN_TEMPLATES) expect(templateContentSchema.safeParse(t.content).error).toBeUndefined();
    expect(BUILTIN_TEMPLATES.map((t) => t.name)).toEqual(["New client onboarding wave", "Policy rollout", "Hiring drive", "Offboarding"]);
    expect(BUILTIN_TEMPLATES.map((t) => t.content.cards.length)).toEqual([9, 7, 7, 8]);
    expect(BUILTIN_TEMPLATES.map((t) => t.dateLabel)).toEqual(["First day of the new team", "Day the policy takes effect", "Target start date", "Last working day"]);
  });
});

const content: TemplateContent = {
  version: 1,
  columns: [
    { name: "To do", isDone: false },
    { name: "Done", isDone: true },
  ],
  labels: [{ name: "Client", tone: "info" }],
  cards: [{ title: "Call them", column: 0, labels: [0], priority: "normal", dueOffsetDays: -3, checklist: ["Agenda"] }],
};
const card = content.cards[0]!;

describe("the template shape", () => {
  const refused = (change: Partial<TemplateContent> | Record<string, unknown>) => expect(templateContentSchema.safeParse({ ...content, ...change }).success).toBe(false);

  it("accepts a good one", () => expect(templateContentSchema.safeParse(content).success).toBe(true));
  it("refuses a missing column or label, a done column, extra keys and too much", () => {
    refused({ cards: [{ ...card, column: 2 }] });
    refused({ cards: [{ ...card, labels: [1] }] });
    refused({ cards: [{ ...card, column: 1 }] });
    refused({ extra: true });
    refused({ cards: [{ ...card, extra: true }] });
    refused({ cards: Array.from({ length: 51 }, () => card) });
    refused({ cards: [{ ...card, dueOffsetDays: 731 }] });
    refused({ version: 2 });
  });
});

describe("a template from a board", () => {
  const snapshot: BoardSnapshot = {
    columns: [
      { id: "done", name: "Done", isDone: true },
      { id: "todo", name: "To do", isDone: false },
    ],
    labels: [
      { id: "l1", name: "Client", tone: "info" },
      { id: "l2", name: "Unused", tone: "neutral" },
    ],
    cards: [
      { columnId: "done", title: "Finished work", priority: "high", dueDate: "2026-12-03", labelIds: ["l1", "gone"], checklist: ["One"], fromTicket: false },
      { columnId: "todo", title: "From a ticket", priority: "normal", dueDate: null, labelIds: [], checklist: [], fromTicket: true },
      { columnId: "todo", title: "No date task", priority: "normal", dueDate: null, labelIds: [], checklist: [], fromTicket: false },
    ],
  };

  it("keeps columns and labels, starts done tasks in an open column and leaves out ticket tasks", () => {
    const made = contentFromBoard(snapshot, "2026-12-01");
    expect(made).toEqual({
      ok: true,
      skippedTicketTasks: 1,
      content: {
        version: 1,
        columns: [
          { name: "Done", isDone: true },
          { name: "To do", isDone: false },
        ],
        labels: [
          { name: "Client", tone: "info" },
          { name: "Unused", tone: "neutral" },
        ],
        cards: [
          { title: "Finished work", column: 1, labels: [0], priority: "high", dueOffsetDays: 2, checklist: ["One"] },
          { title: "No date task", column: 1, labels: [], priority: "normal", dueOffsetDays: null, checklist: [] },
        ],
      },
    });
  });

  it("says why it cannot be made", () => {
    const many = { ...snapshot, cards: Array.from({ length: 51 }, () => snapshot.cards[2]!) };
    expect(contentFromBoard(many, "2026-12-01")).toEqual({ ok: false, error: "A template holds 50 starter tasks at most. Archive some tasks first." });
    const allDone = { ...snapshot, columns: [snapshot.columns[0]!], cards: [] };
    expect(contentFromBoard(allDone, "2026-12-01")).toEqual({ ok: false, error: "A template needs a column that does not count as done." });
    const far = { ...snapshot, cards: [{ ...snapshot.cards[2]!, dueDate: "2030-01-01" }] };
    expect(contentFromBoard(far, "2026-12-01")).toEqual({ ok: false, error: "A due date is more than two years from the key date." });
  });
});

describe("saying when a starter task is due", () => {
  it("counts days from the key date in words", () => {
    expect([null, 0, 1, 4, -1, -14].map(offsetLabel)).toEqual(["no date", "same day", "1 day after", "4 days after", "1 day before", "14 days before"]);
  });
});
