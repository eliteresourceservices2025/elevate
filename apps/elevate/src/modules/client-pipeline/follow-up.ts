import { STUCK_DAYS, isOpenStatus, type DealStatus } from "./constants";

// When a deal needs a follow-up. Pure, so the list, the board, the summary and the daily job agree.

export type FollowUpInput = { status: DealStatus; statusOn: string; nextFollowUpDate: string | null };
export type FollowUpReason = "due" | "stuck" | null;

const dayNumber = (ymd: string) => Math.floor(Date.parse(`${ymd}T00:00:00Z`) / 86_400_000);

/** Days between two yyyy-MM-dd dates (b - a). */
export const daysBetween = (a: string, b: string) => dayNumber(b) - dayNumber(a);

/**
 * "due": the follow-up date is today or earlier. "stuck": no follow-up date and the deal has waited for its contract more than
 * STUCK_DAYS days. A closed deal (placed, no longer interested) never needs one.
 */
export function followUpReason(deal: FollowUpInput, today: string): FollowUpReason {
  if (!isOpenStatus(deal.status)) return null;
  if (deal.nextFollowUpDate) return deal.nextFollowUpDate <= today ? "due" : null;
  if (deal.status === "waiting_for_contract" && daysBetween(deal.statusOn, today) > STUCK_DAYS) return "stuck";
  return null;
}

export const needsFollowUp = (deal: FollowUpInput, today: string) => followUpReason(deal, today) !== null;
