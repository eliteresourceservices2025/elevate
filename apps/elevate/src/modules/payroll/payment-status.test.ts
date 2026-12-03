import { describe, expect, it } from "vitest";
import { BANK_STATUS_LABELS, PAYMENT_LABELS as P } from "./constants";
import { describeChange } from "./history-format";
import { BANK_STATUS_VARIANT, countPayments, DEFAULT_BANK_STATUS, groupOf, statusRank } from "./payment-status";
import { sortPayments, type SortablePayment } from "./payment-sort";
import { exportRemitlySchema, paymentStatusSchema } from "./validators";

// Invented people. Where a payment stands at the bank (pending, cleared, failed) and which Remitly list a person is on (owner decision 2026-12-03).

const RUN = "11111111-1111-4111-8111-111111111111";
const PERSON = "22222222-2222-4222-8222-222222222222";
const PAYMENT = "33333333-3333-4333-8333-333333333333";

describe("bank status", () => {
  it("a payment with no status yet is pending, and each state has its own colour and word", () => {
    expect(DEFAULT_BANK_STATUS).toBe("pending");
    expect(BANK_STATUS_VARIANT).toEqual({ cleared: "success", pending: "warning", failed: "destructive" });
    expect(BANK_STATUS_LABELS).toEqual({ pending: "Pending", cleared: "Cleared", failed: "Failed" });
  });

  it("counts paid people by state, and says only the states that are there", () => {
    const c = countPayments([{ payment: { bankStatus: "cleared" } }, { payment: { bankStatus: "cleared" } }, { payment: { bankStatus: "failed" } }, { payment: null }]);
    expect(c).toEqual({ people: 4, paid: 3, cleared: 2, pending: 0, failed: 1 });
    expect(P.counts(c)).toBe("2 cleared · 1 failed");
    expect(P.counts(countPayments([{ payment: null }]))).toBe("");
  });

  it("sorts the work left first: not paid yet, failed, pending, cleared", () => {
    const row = (name: string, bankStatus?: "pending" | "cleared" | "failed"): SortablePayment => ({ name, clients: "", payment: bankStatus ? { paidOn: "2030-11-12", usdCents: null, bankStatus } : null });
    const rows = [row("Ana", "cleared"), row("Ben", "pending"), row("Cora"), row("Dan", "failed")];
    expect(sortPayments(rows, { key: "status", dir: "asc" }).map((r) => r.name)).toEqual(["Cora", "Dan", "Ben", "Ana"]);
    expect(sortPayments(rows, { key: "status", dir: "desc" }).map((r) => r.name)).toEqual(["Ana", "Ben", "Dan", "Cora"]);
    // An older payment without a state reads as pending.
    expect(statusRank({})).toBe(statusRank({ bankStatus: "pending" }));
  });

  it("puts a person with any per-FTE line on the internal team's list", () => {
    expect(groupOf([false, false])).toBe("contractors");
    expect(groupOf([false, true])).toBe("internal");
    expect(groupOf([])).toBe("contractors");
  });

  it("history shows the new state and which list was downloaded", () => {
    const names = { user: () => null, employee: () => null } as unknown as Parameters<typeof describeChange>[2];
    const status = describeChange("payment_status_set", { status: "cleared" }, names);
    expect(JSON.stringify(status)).toContain("Cleared");
    const list = describeChange("list_exported", { rows: 3, group: "internal" }, names);
    expect(JSON.stringify(list)).toContain("Internal team (paid per FTE)");
  });
});

describe("paymentStatusSchema", () => {
  const base = { runId: RUN, employeeId: PERSON, paymentId: PAYMENT };

  it("takes one of the three states", () => {
    for (const status of ["pending", "cleared", "failed"]) expect(paymentStatusSchema.safeParse({ ...base, status }).success).toBe(true);
    expect(paymentStatusSchema.safeParse({ ...base, status: "paid" }).success).toBe(false);
    expect(paymentStatusSchema.safeParse({ ...base, paymentId: "nope", status: "cleared" }).success).toBe(false);
  });

  it("allows a short plain reason, only with a failure", () => {
    expect(paymentStatusSchema.safeParse({ ...base, status: "failed", reason: "  Account closed  " })).toMatchObject({ success: true, data: { reason: "Account closed" } });
    expect(paymentStatusSchema.safeParse({ ...base, status: "cleared", reason: "Arrived" }).success).toBe(false);
    expect(paymentStatusSchema.safeParse({ ...base, status: "failed", reason: "x".repeat(201) }).success).toBe(false);
    expect(paymentStatusSchema.safeParse({ ...base, status: "failed", reason: "<b>no</b>" }).success).toBe(false);
  });
});

describe("exportRemitlySchema", () => {
  it("takes an optional list: contractors or the internal team", () => {
    expect(exportRemitlySchema.safeParse({ runId: RUN }).success).toBe(true);
    expect(exportRemitlySchema.safeParse({ runId: RUN, group: "internal" }).success).toBe(true);
    expect(exportRemitlySchema.safeParse({ runId: RUN, group: "contractors" }).success).toBe(true);
    expect(exportRemitlySchema.safeParse({ runId: RUN, group: "everyone" }).success).toBe(false);
  });
});
