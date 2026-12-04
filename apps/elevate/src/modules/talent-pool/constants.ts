// The applicant pool: people HR keeps on hand to put forward to clients (from Jobstreet, Facebook, referrals, email or the careers page).
// Statuses are the ones HR asked for (2026-12-04), plus "hired" and "not qualified" for the people their sheets already keep apart.

import { POOL_MONTHS, addMonthsUtc } from "@/modules/recruiting/constants";

export const POOL_STATUSES = ["active_pool", "pending_vr", "pending_portfolio", "pending_system_check", "withdrew", "failed_client_interview", "hired", "not_qualified"] as const;
export type PoolStatus = (typeof POOL_STATUSES)[number];
export const POOL_STATUS_LABELS: Record<PoolStatus, string> = {
  active_pool: "Active pool",
  pending_vr: "Pending VR",
  pending_portfolio: "Pending portfolio",
  pending_system_check: "Pending system check",
  withdrew: "Application withdrew",
  failed_client_interview: "Failed client interview",
  hired: "Hired",
  not_qualified: "Not qualified",
};
/** Statuses that mean the person is no longer being put forward (shown muted, and never chosen for a client link). */
export const CLOSED_STATUSES: readonly PoolStatus[] = ["withdrew", "hired", "not_qualified"];
export const isPoolStatus = (v: unknown): v is PoolStatus => typeof v === "string" && (POOL_STATUSES as readonly string[]).includes(v);

/**
 * HR (2026-12-04): Active pool means the person passed the initial interview and the system check. So the mark "Passed initial
 * interview and system check" IS the move to Active pool, kept in the status history with who, when and the optional remark. Leaving
 * Active pool later (hired, a failed client interview) does not undo it.
 */
export const PASSED_CHECKS_LABEL = "Passed initial interview and system check";
export type PassedChecks = { at: Date; byName: string | null; note: string | null };
type HistoryStep = { fromStatus: PoolStatus | null; toStatus: PoolStatus; at: Date; byName: string | null; note: string | null };

/** When someone first reached Active pool (history newest first, as the profile reads it), or null if they never did. */
export function passedChecks(status: PoolStatus, history: readonly HistoryStep[], created: { at: Date; byName: string | null }): PassedChecks | null {
  const oldestFirst = [...history].sort((a, b) => a.at.getTime() - b.at.getTime());
  // The status they were added with is the oldest step's starting point (or today's status when it never changed).
  const startedAs = oldestFirst.length ? oldestFirst[0].fromStatus : status;
  if (startedAs === "active_pool") return { at: created.at, byName: created.byName, note: null };
  const first = oldestFirst.find((h) => h.toStatus === "active_pool");
  return first ? { at: first.at, byName: first.byName, note: first.note } : null;
}

export const POOL_SOURCES = ["jobstreet", "facebook", "referral", "email", "careers_page", "talenthr", "indeed", "linkedin", "other"] as const;
export type PoolSource = (typeof POOL_SOURCES)[number];
export const POOL_SOURCE_LABELS: Record<PoolSource, string> = {
  jobstreet: "Jobstreet",
  facebook: "Facebook",
  referral: "Referral",
  email: "Email",
  careers_page: "Our careers page",
  talenthr: "TalentHR",
  indeed: "Indeed",
  linkedin: "LinkedIn",
  other: "Other",
};
export const isPoolSource = (v: unknown): v is PoolSource => typeof v === "string" && (POOL_SOURCES as readonly string[]).includes(v);

/** How the applicant told HR they agree to be kept in the pool and shown to clients. */
export const CONSENT_METHODS = ["phone", "email", "chat", "in_person", "careers_form"] as const;
export type ConsentMethod = (typeof CONSENT_METHODS)[number];
export const CONSENT_METHOD_LABELS: Record<ConsentMethod, string> = {
  phone: "By phone",
  email: "By email",
  chat: "By chat or text",
  in_person: "In person",
  careers_form: "On our careers form",
};

export const MAX_FOLDERS = 200;
export const MAX_BULK = 100;

export type ConsentState = "valid" | "expired" | "missing";

export function consentState(row: { consentAt: Date | null; consentExpiresAt: Date | null }, now = new Date()): ConsentState {
  if (!row.consentAt || !row.consentExpiresAt) return "missing";
  return row.consentExpiresAt.getTime() > now.getTime() ? "valid" : "expired";
}

/** Only someone whose recorded agreement still lasts may be shown to a client. */
export function hasValidConsent(row: { consentAt: Date | null; consentExpiresAt: Date | null }, now = new Date()): boolean {
  return consentState(row, now) === "valid";
}

/** Where a status falls in HR's working order (the order of POOL_STATUSES), for sorting by status. */
export function statusSortOrder(status: PoolStatus): number {
  return POOL_STATUSES.indexOf(status);
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Why a consent date (YYYY-MM-DD) cannot be recorded, or null when it can. Judged in whole UTC days so the answer is the same
 * at any time of day: up to one day ahead (Manila is ahead of Arizona), and only while the agreement would still last past today.
 */
export function consentDateProblem(at: string, now = new Date()): string | null {
  const day = new Date(`${at}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(at) || Number.isNaN(day.getTime()) || ymd(day) !== at) return "Choose the date they agreed";
  if (at > ymd(new Date(now.getTime() + 86_400_000))) return "The date they agreed cannot be in the future.";
  if (ymd(addMonthsUtc(day, POOL_MONTHS)) <= ymd(now)) return `That agreement has already run out (it lasts ${POOL_MONTHS} months). Ask them again.`;
  return null;
}

// ---- Files (phase 2) --------------------------------------------------------------------------------------------------------

export const POOL_FILE_KINDS = ["resume", "portfolio", "video"] as const;
export type PoolFileKind = (typeof POOL_FILE_KINDS)[number];
export const POOL_FILE_KIND_LABELS: Record<PoolFileKind, string> = { resume: "Resume", portfolio: "Portfolio", video: "Video resume" };
/** Video resumes can be longer than announcement videos: 200 MB (the hosted storage project's file size cap must allow it). */
export const MAX_POOL_VIDEO_BYTES = 200 * 1024 * 1024;
/** Active files of one kind per person; older ones are archived to make room. */
export const MAX_ACTIVE_FILES_PER_KIND = 10;

// ---- Interviews, system checks and follow-ups (phase 3) ---------------------------------------------------------------------

export const POOL_EVENT_KINDS = ["initial_interview", "system_check", "client_interview"] as const;
export type PoolEventKind = (typeof POOL_EVENT_KINDS)[number];
export const POOL_EVENT_KIND_LABELS: Record<PoolEventKind, string> = { initial_interview: "Initial interview", system_check: "System check", client_interview: "Client interview" };
/** What can be scheduled now. System checks are no longer scheduled (HR, 2026-12-04): HR marks PASSED_CHECKS_LABEL instead. Older ones keep working. */
export const SCHEDULED_EVENT_KINDS = ["initial_interview", "client_interview"] as const satisfies readonly PoolEventKind[];

const COMMON_OUTCOMES = ["scheduled", "confirmed", "no_show", "rescheduled", "cancelled"] as const;
const INTERVIEW_RESULTS = ["pass", "fail"] as const;
/** What HR's sheets wrote in the SC column: passed, needs a better computer or internet, or uses a Mac. */
export const SC_RESULTS = ["sc_pass", "sc_needs_upgrade", "sc_mac"] as const;
export type ScResult = (typeof SC_RESULTS)[number];
export const POOL_OUTCOMES = [...COMMON_OUTCOMES, ...INTERVIEW_RESULTS, ...SC_RESULTS] as const;
export type PoolOutcome = (typeof POOL_OUTCOMES)[number];
export const POOL_OUTCOME_LABELS: Record<PoolOutcome, string> = {
  scheduled: "Scheduled",
  confirmed: "Confirmed",
  no_show: "No show",
  rescheduled: "Rescheduled",
  cancelled: "Cancelled",
  pass: "Passed",
  fail: "Failed",
  sc_pass: "System check passed",
  sc_needs_upgrade: "Needs an upgrade",
  sc_mac: "Uses a Mac",
};

/** The outcomes an event of this kind can have (a database check holds the same rule). */
export function outcomesFor(kind: PoolEventKind): PoolOutcome[] {
  return [...COMMON_OUTCOMES, ...(kind === "system_check" ? SC_RESULTS : INTERVIEW_RESULTS)];
}
/** Still to happen: its time and people can be changed. Any other outcome is final for that event (HR schedules a new one). */
export const isOpenOutcome = (o: PoolOutcome): boolean => o === "scheduled" || o === "confirmed";

export const MIN_EVENT_MINUTES = 5;
export const MAX_EVENT_MINUTES = 480;

export const FOLLOW_UP_ABOUT = ["vr", "portfolio", "system_check", "availability", "documents", "other"] as const;
export type FollowUpAbout = (typeof FOLLOW_UP_ABOUT)[number];
export const FOLLOW_UP_ABOUT_LABELS: Record<FollowUpAbout, string> = { vr: "Video resume", portfolio: "Portfolio", system_check: "System check", availability: "Availability", documents: "Documents", other: "Something else" };
export const FOLLOW_UP_CHANNELS = ["email", "sms", "whatsapp", "call"] as const;
export type FollowUpChannel = (typeof FOLLOW_UP_CHANNELS)[number];
export const FOLLOW_UP_CHANNEL_LABELS: Record<FollowUpChannel, string> = { email: "Email", sms: "Text (SMS)", whatsapp: "WhatsApp", call: "Call" };

const YEAR_MS = 366 * 86_400_000;

/** Why an interview or check cannot be at this time, or null: at most about a year back (logging an old one) or ahead. */
export function eventTimeProblem(at: Date, now = new Date()): string | null {
  if (Number.isNaN(at.getTime())) return "Choose the date and time";
  if (Math.abs(at.getTime() - now.getTime()) > YEAR_MS) return "Choose a time within a year of today.";
  return null;
}

/** Why a follow-up day (YYYY-MM-DD) cannot be recorded, or null: never ahead (one day of slack, Manila is ahead), at most a year back. */
export function followUpDayProblem(on: string, now = new Date()): string | null {
  const day = new Date(`${on}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(on) || Number.isNaN(day.getTime()) || ymd(day) !== on) return "Choose the day you followed up";
  if (on > ymd(new Date(now.getTime() + 86_400_000))) return "The day cannot be in the future.";
  if (now.getTime() - day.getTime() > YEAR_MS) return "Choose a day within the past year.";
  return null;
}

// ---- Client links (phase 4) -----------------------------------------------------------------------------------------------

/** A client link lasts 14 days unless HR picks another length (1 to 90 days). */
export const SHARE_DEFAULT_DAYS = 14;
export const SHARE_MIN_DAYS = 1;
export const SHARE_MAX_DAYS = 90;
/** People on one link. */
export const MAX_SHARE_PEOPLE = 50;
export const SHARE_NOTE_MAX = 1000;

export const SHARE_DECISIONS = ["interview", "not_fit"] as const;
export type ShareDecision = (typeof SHARE_DECISIONS)[number];
export const SHARE_DECISION_LABELS: Record<ShareDecision, string> = { interview: "Interview this person", not_fit: "Not a fit" };

export type ShareProblem = "no_consent" | "archived" | "closed";
export const SHARE_PROBLEM_LABELS: Record<ShareProblem, string> = { no_consent: "No valid consent", archived: "Archived", closed: "Closed status" };

/** Why someone cannot be on a client link right now, or null. Checked when they are added and again on every view of the link. */
export function shareProblem(
  a: { status: PoolStatus; archivedAt: Date | null; anonymizedAt: Date | null; consentAt: Date | null; consentExpiresAt: Date | null },
  now = new Date(),
): ShareProblem | null {
  if (a.archivedAt || a.anonymizedAt) return "archived";
  if (CLOSED_STATUSES.includes(a.status)) return "closed";
  if (!hasValidConsent(a, now)) return "no_consent";
  return null;
}

/** The secret part of a client link: 32 random bytes in base64url. */
export const isShareToken = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);

export const shareExpiry = (from: Date, days: number) => new Date(from.getTime() + days * 86_400_000);

export type ShareState = "active" | "expired" | "off";
export const SHARE_STATE_LABELS: Record<ShareState, string> = { active: "Active", expired: "Expired", off: "Turned off" };
export function shareState(s: { revokedAt: Date | null; expiresAt: Date }, now = new Date()): ShareState {
  if (s.revokedAt) return "off";
  return s.expiresAt.getTime() > now.getTime() ? "active" : "expired";
}
