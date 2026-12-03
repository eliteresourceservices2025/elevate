// Where a recorded payment stands at the bank, and which group a person is paid in (owner decision 2026-12-03). Pure: no database, no
// secrets, safe on the client. The colour is only ever paired with the word, so it never carries meaning on its own.

export const BANK_STATUSES = ["pending", "cleared", "failed"] as const;
export type BankStatus = (typeof BANK_STATUSES)[number];

/** A payment with no status row yet is pending: sent in Remitly and waiting for the bank. */
export const DEFAULT_BANK_STATUS: BankStatus = "pending";

/** Contractors, or the internal team paid per FTE (a person with any per-FTE line on the run). */
export const PAYMENT_GROUPS = ["contractors", "internal"] as const;
export type PaymentGroup = (typeof PAYMENT_GROUPS)[number];

export const groupOf = (perFteLines: readonly boolean[]): PaymentGroup => (perFteLines.some(Boolean) ? "internal" : "contractors");

/** Badge variant per state: green cleared, yellow pending, red failed; grey for not paid yet. */
export const BANK_STATUS_VARIANT: Record<BankStatus, "success" | "warning" | "destructive"> = {
  cleared: "success",
  pending: "warning",
  failed: "destructive",
};

export type PaymentCounts = { people: number; paid: number; cleared: number; pending: number; failed: number };

/** Counts for a section's heading line ("40 of 43 paid · 36 cleared · 3 pending · 1 failed"). */
export function countPayments(people: readonly { payment: { bankStatus: BankStatus } | null }[]): PaymentCounts {
  const counts: PaymentCounts = { people: people.length, paid: 0, cleared: 0, pending: 0, failed: 0 };
  for (const p of people) {
    if (!p.payment) continue;
    counts.paid += 1;
    counts[p.payment.bankStatus] += 1;
  }
  return counts;
}

/** Order for the Status sort, most work left first: not paid yet, failed, pending, cleared. A payment without a state reads as pending. */
export const statusRank = (payment: { bankStatus?: BankStatus } | null): number => (payment ? { failed: 1, pending: 2, cleared: 3 }[payment.bankStatus ?? DEFAULT_BANK_STATUS] : 0);
