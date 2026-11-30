import { differenceInCalendarDays, parseISO } from "date-fns";
import type { RoleSlug } from "@/lib/roles";

// Pure rules for boards: card order, who may do what, and the My tasks groups. No server-only imports, so screens may use them too.

export const MEMBER_ROLES = ["owner", "editor", "viewer"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];
/** What a person is on a card: a board member's role, or an assignee who is not a member and sees only that card. */
export type Access = MemberRole | "assignee";

/** Who can create boards and be a member. Contractors/VAs can only be assigned to a card. */
export const STAFF_ROLES: readonly RoleSlug[] = ["super_admin", "hr_admin", "team_lead", "recruiter", "executive"];

export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABELS: Record<Priority, string> = { low: "Low", normal: "Normal", high: "High", urgent: "Urgent" };

export const LABEL_TONES = ["neutral", "success", "warning", "info", "destructive"] as const;
export type LabelTone = (typeof LABEL_TONES)[number];

export const DEFAULT_COLUMNS = [
  { name: "To do", isDone: false },
  { name: "In progress", isDone: false },
  { name: "Done", isDone: true },
] as const;

export const BOARD_NAME_MIN = 3;
export const BOARD_NAME_MAX = 80;
export const BOARD_DESCRIPTION_MAX = 2000;
export const COLUMN_NAME_MAX = 40;
export const LABEL_NAME_MAX = 30;
export const MAX_COLUMNS = 12;
export const MAX_LABELS = 20;
export const CARD_TITLE_MIN = 3;
export const CARD_TITLE_MAX = 140;
export const CARD_DESCRIPTION_MAX = 10_000;
export const COMMENT_MAX = 4000;
export const ITEM_MAX = 200;
export const MAX_ITEMS = 50;
export const MAX_ASSIGNEES = 10;
export const MAX_CARD_FILES = 20;
export const MAX_WAITING_CARD_UPLOADS = 6;
export const TEMPLATE_NAME_MIN = 3;
export const TEMPLATE_NAME_MAX = 80;
export const TEMPLATE_DESCRIPTION_MAX = 300;
export const TEMPLATE_DATE_LABEL_MAX = 40;
export const MAX_TEMPLATE_TASKS = 50;
export const MAX_TEMPLATE_OFFSET = 730;
export const MAX_TEMPLATES = 50;

// A rank is a base-36 fraction written without trailing zeros, so plain text order is the card order and there is room between any two.
const BASE = 36n;
const WIDTH = 6;
const STEP = BASE ** 3n;
const MAX_RANK = 64;

const digits = (rank: string, width: number): bigint => {
  let value = 0n;
  for (const char of rank.padEnd(width, "0")) value = value * BASE + BigInt(Number.parseInt(char, 36));
  return value;
};
const written = (value: bigint, width: number): string => value.toString(36).padStart(width, "0").replace(/0+$/, "");

/** A rank between two others (null is the open end). Null means there is no room: renumber the column with evenRanks. */
export function rankBetween(before: string | null, after: string | null): string | null {
  let width = Math.max(WIDTH, before?.length ?? 0, after?.length ?? 0);
  let low = before === null ? 0n : digits(before, width);
  let high = after === null ? BASE ** BigInt(width) : digits(after, width);
  if (low >= high) return null;
  // At an open end, take a small step, so adding card after card does not halve the room each time.
  const scale = BASE ** BigInt(width - WIDTH);
  if (after === null && before !== null && low + STEP * scale < high) return written(low + STEP * scale, width);
  if (before === null && after !== null && high - STEP * scale > low) return written(high - STEP * scale, width);
  while (high - low < 2n) {
    low *= BASE;
    high *= BASE;
    width += 1;
  }
  const rank = written((low + high) / 2n, width);
  return rank.length > MAX_RANK ? null : rank;
}

/** Fresh, evenly spread ranks for a whole column. */
export function evenRanks(count: number): string[] {
  const gap = BASE ** BigInt(WIDTH) / BigInt(count + 1);
  return Array.from({ length: count }, (_, i) => written(gap * BigInt(i + 1), WIDTH));
}

export type Doing = "read_board" | "edit_card" | "comment" | "tick" | "manage_board";

const MAY: Record<Access, readonly Doing[]> = {
  owner: ["read_board", "edit_card", "comment", "tick", "manage_board"],
  editor: ["read_board", "edit_card", "comment", "tick"],
  viewer: ["read_board"],
  assignee: ["comment", "tick"],
};

export function allows(access: Access, what: Doing): boolean {
  // eslint-disable-next-line security/detect-object-injection -- `access` is a typed key
  return MAY[access].includes(what);
}

export type DueGroup = "overdue" | "today" | "this_week" | "later" | "no_date";
export const DUE_GROUPS: readonly DueGroup[] = ["overdue", "today", "this_week", "later", "no_date"];
export const DUE_GROUP_LABELS: Record<DueGroup, string> = { overdue: "Overdue", today: "Today", this_week: "This week", later: "Later", no_date: "No date" };

/** Where a task sits in My tasks. "This week" is the next seven days. Dates are plain days (yyyy-mm-dd). */
export function dueGroup(dueDate: string | null, today: string): DueGroup {
  if (!dueDate) return "no_date";
  const days = differenceInCalendarDays(parseISO(dueDate), parseISO(today));
  if (days < 0) return "overdue";
  if (days === 0) return "today";
  return days <= 7 ? "this_week" : "later";
}
