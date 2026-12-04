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
