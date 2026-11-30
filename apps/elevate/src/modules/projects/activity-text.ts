// One sentence per kind of card history. Values are already readable names or dates (or nothing).

import { PRIORITY_LABELS, type Priority } from "./rules";

export function activityText(kind: string, from: string | null, to: string | null): string {
  switch (kind) {
    case "created":
      return `added this task${to ? ` to ${to}` : ""}`;
    case "title":
      return "changed the title";
    case "description":
      return "changed the description";
    case "priority":
      return `set the priority to ${PRIORITY_LABELS[to as Priority] ?? to}`;
    case "start_date":
      return to ? `set the start date to ${to}` : "cleared the start date";
    case "due_date":
      return to ? `set the due date to ${to}` : "cleared the due date";
    case "labels":
      return "changed the labels";
    case "column":
      return `moved it from ${from} to ${to}`;
    case "order":
      return "moved it within its column";
    case "completed":
      return "marked it done by changing its column";
    case "reopened":
      return "reopened it by changing its column";
    case "assigned":
      return `assigned ${to}`;
    case "unassigned":
      return `unassigned ${from}`;
    case "item_added":
      return "added a checklist item";
    case "item_removed":
      return "removed a checklist item";
    case "item_done":
      return "ticked a checklist item";
    case "item_reopened":
      return "unticked a checklist item";
    case "comment":
      return "commented";
    case "comment_edit":
      return "edited a comment";
    case "comment_remove":
      return "removed a comment";
    case "file_added":
      return "added a file";
    case "file_removed":
      return "removed a file";
    case "archived":
      return "archived the task";
    case "restored":
      return "restored the task";
    default:
      return "changed the task";
  }
}
