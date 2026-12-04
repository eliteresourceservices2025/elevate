// The applicant pool: people HR keeps on hand to put forward to clients (from Jobstreet, Facebook, referrals, email or the careers page).
// Statuses are the ones HR asked for (2026-12-04), plus "hired" and "not qualified" for the people their sheets already keep apart.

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
