import type { StatusTone } from "@/components/status-chip";

// Client pipeline: prospective and current clients and where each VA-staffing deal stands (owner request 2026-12-04, replaces the
// executives' Google Sheet). Pure values only, safe for the browser.

export const DEAL_STATUSES = ["initial_meeting", "contract_sent", "waiting_for_contract", "contract_signed", "interviewing", "placed", "no_longer_interested"] as const;
export type DealStatus = (typeof DEAL_STATUSES)[number];

export const STATUS_LABELS: Record<DealStatus, string> = {
  initial_meeting: "Initial meeting",
  contract_sent: "Contract sent",
  waiting_for_contract: "Waiting for contract",
  contract_signed: "Contract signed",
  interviewing: "Interviewing",
  placed: "Placed",
  no_longer_interested: "No longer interested",
};

export const STATUS_TONES: Record<DealStatus, StatusTone> = {
  initial_meeting: "neutral",
  contract_sent: "info",
  waiting_for_contract: "warning",
  contract_signed: "info",
  interviewing: "info",
  placed: "success",
  no_longer_interested: "danger",
};

/** Closed deals: no follow-up badge, no reminder, not counted as "active". */
export const CLOSED_STATUSES: readonly DealStatus[] = ["placed", "no_longer_interested"];
export const isOpenStatus = (s: DealStatus) => !CLOSED_STATUSES.includes(s);

/** A recruiting opening can be made from a deal at contract signed or later (never from a lost deal). */
export const OPENING_STATUSES: readonly DealStatus[] = ["contract_signed", "interviewing", "placed"];

/** A deal in "Waiting for contract" longer than this (days, no follow-up date set) needs a follow-up (owner decision 2026-12-04). */
export const STUCK_DAYS = 7;

/** Closed columns on the board show only this many recent days; the table shows everything. */
export const BOARD_CLOSED_DAYS = 90;

export const NOTE_MAX = 2000;
export const PATIENT_WARNING = "Never write patient details here: no names, dates of birth or medical information of a client's patients.";

export const isDealStatus = (v: unknown): v is DealStatus => typeof v === "string" && (DEAL_STATUSES as readonly string[]).includes(v);
