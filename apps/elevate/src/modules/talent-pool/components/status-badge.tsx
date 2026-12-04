import { StatusChip, type StatusTone } from "@/components/status-chip";
import { POOL_OUTCOME_LABELS, POOL_STATUS_LABELS, SHARE_DECISION_LABELS, SHARE_STATE_LABELS, type ConsentState, type PoolOutcome, type PoolStatus, type ShareDecision, type ShareState } from "../constants";

const TONE: Record<PoolStatus, StatusTone> = {
  active_pool: "success",
  pending_vr: "warning",
  pending_portfolio: "warning",
  pending_system_check: "warning",
  failed_client_interview: "danger",
  withdrew: "neutral",
  not_qualified: "neutral",
  hired: "info",
};

export function PoolStatusBadge({ status }: { status: PoolStatus }) {
  return <StatusChip tone={TONE[status]}>{POOL_STATUS_LABELS[status]}</StatusChip>;
}

const CONSENT: Record<ConsentState, { tone: StatusTone; label: string }> = {
  valid: { tone: "success", label: "Consent on file" },
  expired: { tone: "danger", label: "Consent expired" },
  missing: { tone: "neutral", label: "No consent yet" },
};

export function ConsentBadge({ state }: { state: ConsentState }) {
  const c = CONSENT[state];
  return <StatusChip tone={c.tone}>{c.label}</StatusChip>;
}

const OUTCOME_TONE: Record<PoolOutcome, StatusTone> = {
  scheduled: "info",
  confirmed: "info",
  no_show: "danger",
  rescheduled: "warning",
  cancelled: "neutral",
  pass: "success",
  fail: "danger",
  sc_pass: "success",
  sc_needs_upgrade: "warning",
  sc_mac: "warning",
};

export function OutcomeBadge({ outcome }: { outcome: PoolOutcome }) {
  return <StatusChip tone={OUTCOME_TONE[outcome]}>{POOL_OUTCOME_LABELS[outcome]}</StatusChip>;
}

const SHARE_TONE: Record<ShareState, StatusTone> = { active: "success", expired: "neutral", off: "neutral" };

export function ShareStateBadge({ state }: { state: ShareState }) {
  return <StatusChip tone={SHARE_TONE[state]}>{SHARE_STATE_LABELS[state]}</StatusChip>;
}

export function DecisionBadge({ decision }: { decision: ShareDecision }) {
  return <StatusChip tone={decision === "interview" ? "success" : "neutral"}>{SHARE_DECISION_LABELS[decision]}</StatusChip>;
}

/** Passed the initial interview and system check (they reached Active pool). */
export function PassedChecksBadge() {
  return <StatusChip tone="success">Passed</StatusChip>;
}
