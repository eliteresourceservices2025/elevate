// The Support desk's rules: categories, routing, reply targets and status changes. Pure (no database, no server-only) so screens use them too.

export const CATEGORIES = ["hours", "tracker_app", "device", "internet_power", "sign_in", "other"] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_INFO: Record<Category, { label: string; hint: string }> = {
  hours: { label: "My hours", hint: "Clock-in, breaks, missing hours" },
  tracker_app: { label: "Time tracker app", hint: "ELEVATE Tracker or Jibble not working" },
  device: { label: "Device", hint: "Laptop, headset" },
  internet_power: { label: "Internet or power", hint: "Outage" },
  sign_in: { label: "Sign-in", hint: "Account, MFA" },
  other: { label: "Other", hint: "Anything else" },
};

export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABELS: Record<Priority, string> = { low: "Low", normal: "Normal", high: "High", urgent: "Urgent" };

export const STATUSES = ["new", "open", "waiting_on_requester", "resolved", "closed"] as const;
export type Status = (typeof STATUSES)[number];
export const STATUS_LABELS: Record<Status, string> = { new: "New", open: "Open", waiting_on_requester: "Waiting on requester", resolved: "Resolved", closed: "Closed" };

/** Who picks a ticket up: the person's lead (time matters) or the support agents. HR can take over either. */
export type Route = "lead" | "desk";

/** First-reply targets in calendar hours (HR can change them). */
export const DEFAULT_TARGET_HOURS: Record<Priority, number> = { low: 72, normal: 24, high: 4, urgent: 1 };

export const SUBJECT_MIN = 3;
export const SUBJECT_MAX = 120;
export const DETAILS_MIN = 10;
export const DETAILS_MAX = 2000;
export const MAX_FILES = 3;
export const MAX_FILE_BYTES = 5_000_000;
export const MAX_UNRESOLVED = 10;
export const MAX_WAITING_UPLOADS = 6;
/** How far back "the day affected" may be. */
export const WORK_DATE_MAX_DAYS = 31;
/** A resolved ticket closes by itself after this long. */
export const AUTO_CLOSE_DAYS = 7;
/** Screenshots are deleted this long after the ticket closes. */
export const FILE_KEEP_DAYS = 90;

export const routeFor = (c: Category): Route => (c === "hours" || c === "internet_power" ? "lead" : "desk");
export const defaultPriority = (c: Category): Priority => (c === "internet_power" || c === "sign_in" ? "high" : "normal");
export const needsScreenshot = (c: Category): boolean => c !== "sign_in" && c !== "other";
export const needsWorkDate = (c: Category): boolean => c === "hours" || c === "internet_power";

export function replyDueAt(createdAt: Date, priority: Priority, targets: Record<Priority, number>): Date {
  // Typed Priority keys only, so the lookup cannot be attacker-controlled.
  // eslint-disable-next-line security/detect-object-injection
  return new Date(createdAt.getTime() + targets[priority] * 3_600_000);
}

export function isOverdue(t: { status: Status; firstRepliedAt: Date | null; firstReplyDueAt: Date }, now: Date): boolean {
  return (t.status === "new" || t.status === "open") && t.firstRepliedAt === null && t.firstReplyDueAt.getTime() < now.getTime();
}

/** The status after the requester writes; null means the ticket takes no more replies. */
export function statusAfterRequesterReply(status: Status): Status | null {
  if (status === "closed") return null;
  return status === "waiting_on_requester" || status === "resolved" ? "open" : status;
}

export const ticketRef = (n: number): string => `HD-${String(n).padStart(4, "0")}`;

const span = (ms: number) => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 48 * 60) return minutes % 60 === 0 ? `${minutes / 60}h` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `${Math.round(minutes / 1440)}d`;
};

/** The queue's "Reply due" words: how late, how soon, answered, or nothing owed. */
export function replyDueText(t: { status: Status; firstRepliedAt: Date | null; firstReplyDueAt: Date }, now: Date): string {
  if (t.firstRepliedAt) return "Replied";
  if (t.status !== "new" && t.status !== "open") return "—";
  const left = t.firstReplyDueAt.getTime() - now.getTime();
  return left < 0 ? `Overdue ${span(-left)}` : `in ${span(left)}`;
}

/** The refusal for an upload the server no longer has; the form uploads that picture again. */
export const STALE_UPLOAD = "One of the screenshots is not valid. Add it again.";
